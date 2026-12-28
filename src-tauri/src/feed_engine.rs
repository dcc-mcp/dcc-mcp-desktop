//! Native desktop Feed aggregation, persistent disk cache with legacy inheritance,
//! dynamic topic tags, and shared multi-channel IM delivery (`wecom`, `wechat`,
//! `feishu`, `dingtalk`, `webhook`).
//!
//! Canonical storage lives in `~/.dcc-buddy/` (overridable via `DCC_BUDDY_DATA_DIR`).
//! When canonical files do not exist yet, previously collected `feed-cache.json`,
//! `feed-preferences.json`, and `bot-bindings.json` are non-destructively inherited
//! from an explicit legacy directory or the current user home under .cuemesh.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::Engine as _;
use chrono::Utc;
use hmac::{Hmac, Mac};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::Sha256;
use tauri::Url;
use uuid::Uuid;

const CACHE_TTL_SECONDS: i64 = 10 * 60;
const MAX_CACHED_FEED_ITEMS: usize = 120;
const FEED_USER_AGENT: &str = "DCC-Buddy-Desktop-Feed/0.1.4";

type HmacSha256 = Hmac<Sha256>;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FeedTopicTag {
    pub id: String,
    pub label: String,
    #[serde(default)]
    pub keywords: Vec<String>,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FeedSubscriptionConfig {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub channel_ids: Vec<String>,
    #[serde(default)]
    pub topic_ids: Vec<String>,
    #[serde(default)]
    pub auto_push_on_refresh: bool,
    #[serde(default = "default_max_push_items")]
    pub max_items_per_push: usize,
    #[serde(default = "default_schedule_expr")]
    pub schedule_expr: String,
    #[serde(default)]
    pub last_dispatched_at: Option<String>,
}

impl Default for FeedSubscriptionConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            channel_ids: Vec::new(),
            topic_ids: Vec::new(),
            auto_push_on_refresh: false,
            max_items_per_push: default_max_push_items(),
            schedule_expr: default_schedule_expr(),
            last_dispatched_at: None,
        }
    }
}

fn default_true() -> bool {
    true
}

fn default_max_push_items() -> usize {
    5
}

fn default_schedule_expr() -> String {
    "0 9 * * 1-5".to_string()
}

pub fn default_topic_tags() -> Vec<FeedTopicTag> {
    vec![
        FeedTopicTag {
            id: "DCC & 3D AI".to_string(),
            label: "DCC & 3D AI".to_string(),
            keywords: vec![
                "blender".into(),
                "houdini".into(),
                "maya".into(),
                "unreal".into(),
                "ue5".into(),
                "usd".into(),
                "openusd".into(),
                "3d".into(),
                "gltf".into(),
                "dcc".into(),
                "auroraview".into(),
            ],
            enabled: true,
        },
        FeedTopicTag {
            id: "MCP 生态".to_string(),
            label: "MCP 生态".to_string(),
            keywords: vec![
                "mcp".into(),
                "modelcontextprotocol".into(),
                "fastmcp".into(),
                "dcc-mcp".into(),
            ],
            enabled: true,
        },
        FeedTopicTag {
            id: "Agent & LLM".to_string(),
            label: "Agent & LLM".to_string(),
            keywords: vec![
                "agent".into(),
                "llm".into(),
                "claude".into(),
                "codex".into(),
                "gemini".into(),
                "openai".into(),
                "cuemesh".into(),
            ],
            enabled: true,
        },
        FeedTopicTag {
            id: "Rust & Graphics".to_string(),
            label: "Rust & 图形".to_string(),
            keywords: vec![
                "rust".into(),
                "cargo".into(),
                "tauri".into(),
                "wasm".into(),
                "gpu".into(),
                "vulkan".into(),
                "wgpu".into(),
            ],
            enabled: true,
        },
    ]
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FeedPreferences {
    #[serde(default = "default_feed_prompt")]
    pub prompt: String,
    #[serde(default)]
    pub topics: Vec<String>,
    #[serde(default)]
    pub topic_tags: Vec<FeedTopicTag>,
    #[serde(default = "default_feed_layout")]
    pub layout: String,
    #[serde(default)]
    pub liked_ids: Vec<String>,
    #[serde(default)]
    pub subscriptions: FeedSubscriptionConfig,
}

fn default_feed_prompt() -> String {
    "关注 DCC-MCP、Blender / Houdini / Maya / UE5 智能体工作流、Rust 工具链与最新 AI Agent 开源动态；遇到值得借鉴的仓库请直接给出你能帮我做的落地建议。".to_string()
}

fn default_feed_layout() -> String {
    "x".to_string()
}

impl Default for FeedPreferences {
    fn default() -> Self {
        let tags = default_topic_tags();
        let topics = tags.iter().map(|t| t.id.clone()).collect();
        Self {
            prompt: default_feed_prompt(),
            topics,
            topic_tags: tags,
            layout: default_feed_layout(),
            liked_ids: Vec::new(),
            subscriptions: FeedSubscriptionConfig::default(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FeedPackageCard {
    pub name: String,
    pub author: String,
    pub version: String,
    pub summary: String,
    pub meta: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FeedMetrics {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stars: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub points: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub comments: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub language: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FeedCuratedItem {
    pub id: String,
    pub source_kind: String,
    pub topic_tag: String,
    pub title: String,
    pub summary_before_link: String,
    pub link_text: String,
    pub link_url: String,
    pub summary_after_link: String,
    pub published_at: String,
    pub cover_image_url: Option<String>,
    pub package_card: Option<FeedPackageCard>,
    #[serde(default)]
    pub metrics: FeedMetrics,
    pub action_kind: String,
    pub action_label: String,
    pub chat_prompt: String,
    #[serde(default)]
    pub liked: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FeedCacheFile {
    pub fetched_at: String,
    #[serde(default)]
    pub preferences: Option<FeedPreferences>,
    #[serde(default)]
    pub items: Vec<FeedCuratedItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FeedResponse {
    pub ok: bool,
    #[serde(default)]
    pub unavailable: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub fetched_at: String,
    pub from_cache: bool,
    pub inherited_from_legacy: bool,
    pub fresh_count: usize,
    pub total_cached_count: usize,
    pub preferences: FeedPreferences,
    pub items: Vec<FeedCuratedItem>,
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BotChannelBinding {
    pub id: String,
    /// Reusing an ID after a delete or disable must not revive an old grant.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    reply_revision: Option<String>,
    #[serde(default = "default_agent_id")]
    pub agent_id: String,
    pub platform: String,
    pub bot_name: String,
    #[serde(default)]
    pub cuemesh_channel_id: Option<String>,
    #[serde(default)]
    pub app_id: String,
    #[serde(default)]
    pub webhook_url: String,
    #[serde(default)]
    pub secret_sign: String,
    #[serde(default)]
    pub verification_token: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default = "default_true")]
    pub auto_reply: bool,
    #[serde(default)]
    pub callback_url: String,
    #[serde(default)]
    pub session_id: Option<String>,
    #[serde(default)]
    pub last_run_id: Option<String>,
    #[serde(default)]
    pub last_status: Option<String>,
    #[serde(default)]
    pub last_triggered_at: Option<String>,
}

fn default_agent_id() -> String {
    "voxy-lead".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChannelDispatchResult {
    pub binding_id: String,
    pub bot_name: String,
    pub platform: String,
    pub delivered: bool,
    pub http_status: Option<u16>,
    pub transport: String,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FeedDispatchReport {
    pub ok: bool,
    pub dispatched_at: String,
    pub item_count: usize,
    pub results: Vec<ChannelDispatchResult>,
}

fn data_dir() -> PathBuf {
    if let Some(explicit) = std::env::var_os("DCC_BUDDY_DATA_DIR") {
        let p = PathBuf::from(explicit);
        let _ = fs::create_dir_all(&p);
        return p;
    }
    let dir = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
        .join(".dcc-buddy");
    let _ = fs::create_dir_all(&dir);
    dir
}

fn legacy_data_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(explicit) = std::env::var_os("DCC_BUDDY_LEGACY_DIR").filter(|p| !p.is_empty()) {
        dirs.push(PathBuf::from(explicit));
    }
    if let Some(home) = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")) {
        dirs.push(PathBuf::from(home).join(".cuemesh"));
    }
    dirs
}

fn feed_prefs_path() -> PathBuf {
    data_dir().join("feed-preferences.json")
}

fn feed_cache_path() -> PathBuf {
    data_dir().join("feed-cache.json")
}

fn bot_bindings_path() -> PathBuf {
    data_dir().join("bot-bindings.json")
}

/// Non-destructively inherits a legacy file into `~/.dcc-buddy/` if the canonical file
/// does not exist yet. Returns `true` when data was inherited from a legacy source.
fn inherit_legacy_file_if_missing(canonical: &Path, file_name: &str) -> bool {
    if canonical.is_file() {
        return false;
    }
    for dir in legacy_data_dirs() {
        let candidate = dir.join(file_name);
        if candidate == canonical || !candidate.is_file() {
            continue;
        }
        if let Ok(bytes) = fs::read(&candidate) {
            if let Some(parent) = canonical.parent() {
                let _ = fs::create_dir_all(parent);
            }
            if fs::write(canonical, bytes).is_ok() {
                return true;
            }
        }
    }
    false
}

fn normalize_topic_tags(prefs: &mut FeedPreferences) {
    let defaults_by_id: HashMap<String, FeedTopicTag> = default_topic_tags()
        .into_iter()
        .map(|t| (t.id.to_lowercase(), t))
        .collect();

    if prefs.topic_tags.is_empty() {
        if !prefs.topics.is_empty() {
            let mut derived = Vec::new();
            let mut seen = BTreeSet::new();
            for raw in &prefs.topics {
                let trimmed = raw.trim();
                if trimmed.is_empty() || !seen.insert(trimmed.to_lowercase()) {
                    continue;
                }
                if let Some(known) = defaults_by_id.get(&trimmed.to_lowercase()) {
                    derived.push(known.clone());
                } else {
                    derived.push(FeedTopicTag {
                        id: trimmed.to_string(),
                        label: trimmed.to_string(),
                        keywords: split_keywords(trimmed),
                        enabled: true,
                    });
                }
            }
            if !derived.is_empty() {
                prefs.topic_tags = derived;
            }
        }
        if prefs.topic_tags.is_empty() {
            prefs.topic_tags = default_topic_tags();
        }
    } else {
        let mut clean = Vec::new();
        let mut seen = BTreeSet::new();
        for mut tag in prefs.topic_tags.drain(..) {
            tag.label = tag.label.trim().to_string();
            tag.id = tag.id.trim().to_string();
            if tag.label.is_empty() && !tag.id.is_empty() {
                tag.label = tag.id.clone();
            }
            if tag.id.is_empty() && !tag.label.is_empty() {
                tag.id = tag.label.clone();
            }
            if tag.id.is_empty() || !seen.insert(tag.id.to_lowercase()) {
                continue;
            }
            tag.keywords = tag
                .keywords
                .into_iter()
                .map(|k| k.trim().to_string())
                .filter(|k| !k.is_empty())
                .collect();
            if tag.keywords.is_empty() {
                if let Some(known) = defaults_by_id.get(&tag.id.to_lowercase()) {
                    tag.keywords = known.keywords.clone();
                } else {
                    tag.keywords = split_keywords(&tag.label);
                }
            }
            clean.push(tag);
        }
        if clean.is_empty() {
            clean = default_topic_tags();
        }
        prefs.topic_tags = clean;
    }

    prefs.topics = prefs
        .topic_tags
        .iter()
        .filter(|t| t.enabled)
        .map(|t| t.id.clone())
        .collect();
    if prefs.topics.is_empty() {
        prefs.topics = prefs.topic_tags.iter().map(|t| t.id.clone()).collect();
    }
    if !matches!(prefs.layout.as_str(), "x" | "xiaohongshu" | "moments") {
        prefs.layout = "x".to_string();
    }
    if prefs.subscriptions.max_items_per_push == 0 {
        prefs.subscriptions.max_items_per_push = default_max_push_items();
    }
    prefs.subscriptions.max_items_per_push = prefs.subscriptions.max_items_per_push.clamp(1, 20);
}

fn split_keywords(raw: &str) -> Vec<String> {
    raw.split([',', '，', '&', '/', '|', ';', ' ', '\t'])
        .map(|s| s.trim().to_lowercase())
        .filter(|s| s.chars().count() >= 2)
        .collect()
}

// Binding deletion also edits subscriptions. Serialize both files' read-modify-write
// operations in this process, without holding the lock across network requests.
fn lock_feed_state() -> std::sync::MutexGuard<'static, ()> {
    static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    LOCK.lock().unwrap_or_else(|err| err.into_inner())
}

pub fn load_feed_preferences() -> (FeedPreferences, bool) {
    let _guard = lock_feed_state();
    read_feed_preferences_locked()
}

fn read_feed_preferences_locked() -> (FeedPreferences, bool) {
    let path = feed_prefs_path();
    let inherited = inherit_legacy_file_if_missing(&path, "feed-preferences.json");
    let mut prefs = fs::read_to_string(&path)
        .ok()
        .and_then(|raw| serde_json::from_str::<FeedPreferences>(&raw).ok())
        .unwrap_or_default();
    normalize_topic_tags(&mut prefs);
    if inherited || !path.is_file() {
        let _ = write_feed_preferences_locked(&prefs);
    }
    (prefs, inherited)
}

fn write_feed_preferences_locked(prefs: &FeedPreferences) -> Result<(), String> {
    let mut normalized = prefs.clone();
    normalize_topic_tags(&mut normalized);
    let path = feed_prefs_path();
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("failed creating feed data dir: {e}"))?;
    }
    let body = serde_json::to_string_pretty(&normalized)
        .map_err(|e| format!("failed serializing feed preferences: {e}"))?;
    fs::write(&path, body).map_err(|e| format!("failed writing feed preferences: {e}"))
}

pub fn apply_feed_preferences_patch(patch: &Value) -> Result<FeedPreferences, String> {
    let _guard = lock_feed_state();
    let (mut prefs, _) = read_feed_preferences_locked();

    if let Some(prompt) = patch
        .get("prompt")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        prefs.prompt = prompt.to_string();
    }
    if let Some(layout) = patch.get("layout").and_then(Value::as_str) {
        if matches!(layout, "x" | "xiaohongshu" | "moments") {
            prefs.layout = layout.to_string();
        }
    }
    if let Some(liked_val) = patch.get("likedIds") {
        if let Ok(liked) = serde_json::from_value::<Vec<String>>(liked_val.clone()) {
            prefs.liked_ids = liked;
        }
    }
    if let Some(tags_val) = patch.get("topicTags") {
        if let Ok(tags) = serde_json::from_value::<Vec<FeedTopicTag>>(tags_val.clone()) {
            prefs.topic_tags = tags;
        }
    } else if let Some(topics_val) = patch.get("topics") {
        if let Ok(topics) = serde_json::from_value::<Vec<String>>(topics_val.clone()) {
            if !topics.is_empty() {
                prefs.topics = topics;
                prefs.topic_tags.clear();
            }
        }
    }
    if let Some(subs_val) = patch.get("subscriptions") {
        if let Ok(subs) = serde_json::from_value::<FeedSubscriptionConfig>(subs_val.clone()) {
            prefs.subscriptions = subs;
        }
    }

    normalize_topic_tags(&mut prefs);
    write_feed_preferences_locked(&prefs)?;
    Ok(prefs)
}

pub fn load_feed_cache() -> (Option<FeedCacheFile>, bool) {
    let path = feed_cache_path();
    let inherited = inherit_legacy_file_if_missing(&path, "feed-cache.json");
    let parsed = fs::read_to_string(&path)
        .ok()
        .and_then(|raw| serde_json::from_str::<FeedCacheFile>(&raw).ok());
    (parsed, inherited)
}

fn save_feed_cache(cache: &FeedCacheFile) -> Result<(), String> {
    let path = feed_cache_path();
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("failed creating feed cache dir: {e}"))?;
    }
    let body = serde_json::to_string_pretty(cache)
        .map_err(|e| format!("failed serializing feed cache: {e}"))?;
    fs::write(&path, body).map_err(|e| format!("failed writing feed cache: {e}"))
}

pub fn classify_topic_against_tags(text: &str, tags: &[FeedTopicTag]) -> String {
    let low = text.to_lowercase();
    let mut best_id: Option<&str> = None;
    let mut best_score = 0usize;

    for tag in tags.iter().filter(|t| t.enabled) {
        let mut score = 0usize;
        let label_low = tag.label.to_lowercase();
        let id_low = tag.id.to_lowercase();
        if !label_low.is_empty() && low.contains(&label_low) {
            score += 4;
        }
        if !id_low.is_empty() && id_low != label_low && low.contains(&id_low) {
            score += 4;
        }
        for kw in &tag.keywords {
            let k = kw.trim().to_lowercase();
            if !k.is_empty() && low.contains(&k) {
                score += 2;
            }
        }
        if score > best_score {
            best_score = score;
            best_id = Some(tag.id.as_str());
        }
    }

    if let Some(hit) = best_id {
        return hit.to_string();
    }

    // Fallback: semantic heuristics mapped to active tags when possible
    if low.contains("blender")
        || low.contains("houdini")
        || low.contains("maya")
        || low.contains("unreal")
        || low.contains("usd")
        || low.contains("3d")
        || low.contains("dcc")
    {
        if let Some(t) = tags.iter().find(|t| t.enabled && t.id == "DCC & 3D AI") {
            return t.id.clone();
        }
    }
    if low.contains("mcp") || low.contains("modelcontextprotocol") {
        if let Some(t) = tags.iter().find(|t| t.enabled && t.id == "MCP 生态") {
            return t.id.clone();
        }
    }
    if low.contains("rust")
        || low.contains("tauri")
        || low.contains("vulkan")
        || low.contains("gpu")
    {
        if let Some(t) = tags.iter().find(|t| t.enabled && t.id == "Rust & Graphics") {
            return t.id.clone();
        }
    }
    tags.iter()
        .find(|t| t.enabled)
        .or_else(|| tags.first())
        .map(|t| t.id.clone())
        .unwrap_or_else(|| "Agent & LLM".to_string())
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DerivedFeedQueries {
    pub gh_queries: Vec<String>,
    pub hn_queries: Vec<String>,
    pub pypi_packages: Vec<String>,
}

pub fn derive_queries_from_preferences(prefs: &FeedPreferences) -> DerivedFeedQueries {
    let mut gh_queries = Vec::new();
    let mut hn_queries = Vec::new();
    let mut pypi_packages = BTreeSet::from([
        "dcc-mcp-core".to_string(),
        "auroraview".to_string(),
        "fastmcp".to_string(),
    ]);

    let active_tags: Vec<&FeedTopicTag> = prefs.topic_tags.iter().filter(|t| t.enabled).collect();
    let combined = format!(
        "{} {}",
        prefs.prompt,
        active_tags
            .iter()
            .map(|t| format!("{} {}", t.label, t.keywords.join(" ")))
            .collect::<Vec<_>>()
            .join(" ")
    )
    .to_lowercase();

    if combined.contains("houdini") || combined.contains("vellum") || combined.contains("破碎") {
        gh_queries.push("houdini mcp OR houdini ai".to_string());
        hn_queries.push("Houdini OR simulation".to_string());
    }
    if combined.contains("blender") || combined.contains("建模") {
        gh_queries.push("blender mcp".to_string());
        hn_queries.push("Blender 3D".to_string());
    }
    if combined.contains("maya") || combined.contains("rig") || combined.contains("绑定") {
        gh_queries.push("maya mcp OR maya python ai".to_string());
        pypi_packages.insert("dcc-mcp-maya".to_string());
    }
    if combined.contains("ue5") || combined.contains("unreal") || combined.contains("虚幻") {
        gh_queries.push("unreal mcp".to_string());
        hn_queries.push("Unreal Engine".to_string());
    }
    if combined.contains("rust") || combined.contains("tauri") || combined.contains("gpu") {
        gh_queries.push("mcp rust agent".to_string());
        hn_queries.push("Rust AI agent".to_string());
    }
    if combined.contains("mcp") || combined.contains("agent") || combined.contains("llm") {
        gh_queries.push("modelcontextprotocol 3d OR dcc".to_string());
        hn_queries.push("MCP agent OR Claude OR Gemini".to_string());
    }

    // Prioritize custom user-defined dynamic tags so newly added/renamed tags fetch fresh matching items
    let default_ids: BTreeSet<String> = default_topic_tags()
        .into_iter()
        .map(|t| t.id.to_lowercase())
        .collect();
    for tag in &active_tags {
        if !default_ids.contains(&tag.id.to_lowercase()) {
            let ascii_terms: Vec<String> = tag
                .keywords
                .iter()
                .chain(std::iter::once(&tag.label))
                .flat_map(|s| split_keywords(s))
                .filter(|w| w.is_ascii() && w.len() >= 3)
                .take(3)
                .collect();
            let q = if !ascii_terms.is_empty() {
                ascii_terms.join(" ")
            } else {
                tag.label.clone()
            };
            if !q.trim().is_empty() {
                gh_queries.insert(0, q.clone());
                hn_queries.insert(0, q);
            }
        }
    }

    if gh_queries.is_empty() {
        gh_queries.push("blender mcp".to_string());
        gh_queries.push("mcp agent rust".to_string());
    }
    if hn_queries.is_empty() {
        hn_queries.push("AI agent MCP".to_string());
        hn_queries.push("3D graphics".to_string());
    }

    let dedup = |items: Vec<String>, limit: usize| -> Vec<String> {
        let mut seen = BTreeSet::new();
        let mut out = Vec::new();
        for item in items {
            let key = item.to_lowercase();
            if seen.insert(key) {
                out.push(item);
                if out.len() >= limit {
                    break;
                }
            }
        }
        out
    };

    DerivedFeedQueries {
        gh_queries: dedup(gh_queries, 4),
        hn_queries: dedup(hn_queries, 3),
        pypi_packages: pypi_packages.into_iter().take(4).collect(),
    }
}

fn parse_rfc3339_millis(raw: &str) -> i64 {
    chrono::DateTime::parse_from_rfc3339(raw)
        .map(|dt| dt.timestamp_millis())
        .unwrap_or(0)
}

/// Incrementally merges newly fetched items with previously cached items without losing history.
/// Returns `(merged_items, newly_added_items)`.
pub fn merge_feed_items(
    existing: Vec<FeedCuratedItem>,
    incoming: Vec<FeedCuratedItem>,
    prefs: &FeedPreferences,
) -> (Vec<FeedCuratedItem>, Vec<FeedCuratedItem>) {
    let liked_set: BTreeSet<&str> = prefs.liked_ids.iter().map(String::as_str).collect();
    let existing_ids: BTreeSet<String> = existing.iter().map(|it| it.id.clone()).collect();
    let mut by_id: BTreeMap<String, FeedCuratedItem> = BTreeMap::new();

    for mut item in existing {
        item.liked = liked_set.contains(item.id.as_str()) || item.liked;
        by_id.insert(item.id.clone(), item);
    }

    let mut newly_added = Vec::new();
    for mut item in incoming {
        let is_new = !existing_ids.contains(&item.id);
        let prev_liked = by_id.get(&item.id).is_some_and(|prev| prev.liked);
        item.liked = liked_set.contains(item.id.as_str()) || prev_liked || item.liked;
        item.topic_tag = classify_topic_against_tags(
            &format!(
                "{} {} {} {}",
                item.title,
                item.link_text,
                item.summary_after_link,
                item.metrics.language.as_deref().unwrap_or("")
            ),
            &prefs.topic_tags,
        );
        if is_new {
            newly_added.push(item.clone());
        }
        by_id.insert(item.id.clone(), item);
    }

    // Re-ensure existing cached items map smoothly to active dynamic tags if their old tag was renamed/removed
    let active_tag_ids: BTreeSet<String> = prefs
        .topic_tags
        .iter()
        .filter(|t| t.enabled)
        .map(|t| t.id.clone())
        .collect();
    let mut merged: Vec<FeedCuratedItem> = by_id
        .into_values()
        .map(|mut item| {
            if !active_tag_ids.contains(&item.topic_tag) {
                item.topic_tag = classify_topic_against_tags(
                    &format!(
                        "{} {} {} {}",
                        item.title,
                        item.link_text,
                        item.summary_after_link,
                        item.metrics.language.as_deref().unwrap_or("")
                    ),
                    &prefs.topic_tags,
                );
            }
            item
        })
        .collect();

    merged.sort_by_key(|item| std::cmp::Reverse(parse_rfc3339_millis(&item.published_at)));
    // Preserve saved favorites outside the rolling history cap so bookmarks are never displaced.
    let (mut liked_items, mut regular_items): (Vec<FeedCuratedItem>, Vec<FeedCuratedItem>) =
        merged.into_iter().partition(|item| item.liked);
    regular_items.truncate(MAX_CACHED_FEED_ITEMS);
    liked_items.append(&mut regular_items);
    liked_items.sort_by_key(|item| std::cmp::Reverse(parse_rfc3339_millis(&item.published_at)));
    (liked_items, newly_added)
}

fn http_client(timeout_secs: u64) -> Result<Client, String> {
    Client::builder()
        .timeout(Duration::from_secs(timeout_secs))
        .user_agent(FEED_USER_AGENT)
        .build()
        .map_err(|e| format!("failed creating HTTP client: {e}"))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum FeedFailure {
    NoSources,
    AllFailed,
}

fn plan_feed_queries(prefs: &FeedPreferences) -> Result<DerivedFeedQueries, FeedFailure> {
    // An explicit opt-out must not silently run the default searches and packages.
    if !prefs.topic_tags.iter().any(|tag| tag.enabled)
        && (!prefs.topic_tags.is_empty() || prefs.prompt.trim().is_empty())
    {
        return Err(FeedFailure::NoSources);
    }
    Ok(derive_queries_from_preferences(prefs))
}

#[derive(Clone, Copy)]
enum FeedSource {
    GitHub,
    PyPi,
    HackerNews,
}

impl FeedSource {
    fn row_key(self, row: &Value) -> Option<&str> {
        fn text<'a>(row: &'a Value, field: &str) -> Option<&'a str> {
            row.get(field)?.as_str().filter(|s| !s.trim().is_empty())
        }
        match self {
            Self::GitHub => {
                row.get("id")?.as_u64().filter(|id| *id > 0)?;
                text(row, "full_name")
            }
            Self::PyPi => {
                let info = row.get("info")?;
                text(info, "version")?;
                text(info, "name")
            }
            Self::HackerNews => {
                text(row, "title")?;
                text(row, "objectID")
            }
        }
    }
}

#[derive(Default)]
struct FeedBatch {
    succeeded: bool,
    rows: Vec<Value>,
    seen: BTreeSet<String>,
}

impl FeedBatch {
    // Only a valid search envelope can represent a successful empty page.
    // A nonempty page with no usable rows is a protocol failure.
    fn record(&mut self, source: FeedSource, reply: Option<(u16, &[u8])>) {
        let Some((200..=299, bytes)) = reply else {
            return;
        };
        let Ok(mut body) = serde_json::from_slice::<Value>(bytes) else {
            return;
        };
        if body.get("ok").and_then(Value::as_bool) == Some(false)
            || body.get("error").is_some_and(|error| !error.is_null())
        {
            return;
        }
        let incomplete = body.get("incomplete_results").and_then(Value::as_bool) == Some(true);
        let rows = match source {
            FeedSource::PyPi => Some(vec![body]),
            FeedSource::GitHub => body
                .get_mut("items")
                .and_then(Value::as_array_mut)
                .map(std::mem::take),
            FeedSource::HackerNews => body
                .get_mut("hits")
                .and_then(Value::as_array_mut)
                .map(std::mem::take),
        };
        let Some(rows) = rows else { return };
        self.succeeded |= rows.is_empty() && !incomplete;
        for row in rows {
            if let Some(key) = source.row_key(&row) {
                self.succeeded = true;
                if self.seen.insert(key.to_owned()) {
                    self.rows.push(row);
                }
            }
        }
    }

    async fn request(&mut self, source: FeedSource, request: reqwest::RequestBuilder) {
        let Ok(response) = request.send().await else {
            return;
        };
        let status = response.status();
        let body = if status.is_success() {
            response.bytes().await.ok()
        } else {
            None
        };
        self.record(
            source,
            body.as_deref().map(|bytes| (status.as_u16(), bytes)),
        );
    }
}

async fn fetch_github_repos(client: &Client, queries: &[String]) -> FeedBatch {
    let mut batch = FeedBatch::default();
    for query in queries {
        let Ok(mut url) = Url::parse("https://api.github.com/search/repositories") else {
            continue;
        };
        url.query_pairs_mut()
            .append_pair("q", query)
            .append_pair("sort", "updated")
            .append_pair("order", "desc")
            .append_pair("per_page", "5");
        let request = client
            .get(url)
            .header("Accept", "application/vnd.github+json");
        batch.request(FeedSource::GitHub, request).await;
    }
    batch
}

async fn fetch_pypi_releases(client: &Client, packages: &[String]) -> FeedBatch {
    let mut batch = FeedBatch::default();
    for pkg in packages {
        let url = format!("https://pypi.org/pypi/{pkg}/json");
        let request = client.get(&url).header("Accept", "application/json");
        batch.request(FeedSource::PyPi, request).await;
    }
    batch
}

async fn fetch_hn_stories(client: &Client, queries: &[String]) -> FeedBatch {
    let mut batch = FeedBatch::default();
    for query in queries {
        let Ok(mut url) = Url::parse("https://hn.algolia.com/api/v1/search_by_date") else {
            continue;
        };
        url.query_pairs_mut()
            .append_pair("query", query)
            .append_pair("tags", "story")
            .append_pair("numericFilters", "points>8")
            .append_pair("hitsPerPage", "5");
        batch.request(FeedSource::HackerNews, client.get(url)).await;
    }
    batch
}

async fn fetch_live_items(
    prefs: &FeedPreferences,
    queries: &DerivedFeedQueries,
) -> Result<Vec<FeedCuratedItem>, FeedFailure> {
    let client = http_client(7).map_err(|_| FeedFailure::AllFailed)?;
    let (repos, pypi_list, hn_stories) = tokio::join!(
        fetch_github_repos(&client, &queries.gh_queries),
        fetch_pypi_releases(&client, &queries.pypi_packages),
        fetch_hn_stories(&client, &queries.hn_queries),
    );
    assemble_live_items(prefs, repos, pypi_list, hn_stories)
}

fn assemble_live_items(
    prefs: &FeedPreferences,
    repos: FeedBatch,
    pypi_list: FeedBatch,
    hn_stories: FeedBatch,
) -> Result<Vec<FeedCuratedItem>, FeedFailure> {
    if !repos.succeeded && !pypi_list.succeeded && !hn_stories.succeeded {
        return Err(FeedFailure::AllFailed);
    }

    let liked_set: BTreeSet<&str> = prefs.liked_ids.iter().map(String::as_str).collect();
    let mut items = Vec::new();
    let now_iso = Utc::now().to_rfc3339();

    for pkg_body in pypi_list.rows.into_iter().take(4) {
        let Some(info) = pkg_body.get("info") else {
            continue;
        };
        let Some(name) = info.get("name").and_then(Value::as_str) else {
            continue;
        };
        let Some(version) = info.get("version").and_then(Value::as_str) else {
            continue;
        };
        let summary = info
            .get("summary")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        let author = info
            .get("author")
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
            .or_else(|| info.get("maintainer").and_then(Value::as_str))
            .unwrap_or("PyPI Maintainer");
        let req_py = info
            .get("requires_python")
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(">=3.10");
        let package_url = info
            .get("package_url")
            .and_then(Value::as_str)
            .map(ToString::to_string)
            .unwrap_or_else(|| format!("https://pypi.org/project/{name}/"));
        let uploaded_at = pkg_body
            .get("releases")
            .and_then(|r| r.get(version))
            .and_then(Value::as_array)
            .and_then(|arr| arr.first())
            .and_then(|f| f.get("upload_time_iso_8601"))
            .and_then(Value::as_str)
            .unwrap_or(&now_iso)
            .to_string();

        let id = format!("pypi_{name}_{version}");
        let short_sum: String = summary.chars().take(54).collect();
        let topic_tag =
            classify_topic_against_tags(&format!("{name} {summary}"), &prefs.topic_tags);

        items.push(FeedCuratedItem {
            id: id.clone(),
            source_kind: "pypi".to_string(),
            topic_tag,
            title: format!(
                "{name} {version} 发布：{}",
                if short_sum.is_empty() {
                    "Python 工具包更新"
                } else {
                    short_sum.as_str()
                }
            ),
            summary_before_link: "PyPI 最新正式发布 ".to_string(),
            link_text: format!("{name} {version}"),
            link_url: package_url.clone(),
            summary_after_link: format!(
                "（Python {req_py}）：{}",
                if summary.is_empty() {
                    "面向桌面与 DCC 自动化的最新正式版已可安装验证。"
                } else {
                    summary
                }
            ),
            published_at: uploaded_at,
            cover_image_url: None,
            package_card: Some(FeedPackageCard {
                name: name.to_string(),
                author: author.to_string(),
                version: version.to_string(),
                summary: summary.to_string(),
                meta: format!("PyPI · Python {req_py}"),
            }),
            metrics: FeedMetrics {
                version: Some(version.to_string()),
                source: Some("PyPI".to_string()),
                ..FeedMetrics::default()
            },
            action_kind: "discuss".to_string(),
            action_label: "Discuss".to_string(),
            chat_prompt: format!(
                "请帮我分析 PyPI 上的 {name} ({version}, {package_url})：它的核心能力是什么，和我们当前的 DCC-MCP 工作流有什么互补或可直接复用的地方？"
            ),
            liked: liked_set.contains(id.as_str()),
        });
    }

    let mut proposal_count = 0usize;
    for repo in repos.rows.into_iter().take(10) {
        let Some(full_name) = repo.get("full_name").and_then(Value::as_str) else {
            continue;
        };
        let repo_name = repo
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or(full_name);
        let repo_id = repo.get("id").and_then(Value::as_u64).unwrap_or(0);
        let html_url = repo
            .get("html_url")
            .and_then(Value::as_str)
            .map(ToString::to_string)
            .unwrap_or_else(|| format!("https://github.com/{full_name}"));
        let desc = repo
            .get("description")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("活跃更新的开源工程仓库");
        let lang = repo
            .get("language")
            .and_then(Value::as_str)
            .unwrap_or("Open Source");
        let stars = repo
            .get("stargazers_count")
            .and_then(Value::as_u64)
            .unwrap_or(0);
        let pushed_at = repo
            .get("pushed_at")
            .and_then(Value::as_str)
            .or_else(|| repo.get("updated_at").and_then(Value::as_str))
            .unwrap_or(&now_iso)
            .to_string();
        let topic_tag =
            classify_topic_against_tags(&format!("{full_name} {desc} {lang}"), &prefs.topic_tags);

        let low = format!("{full_name} {desc}").to_lowercase();
        let actionable = proposal_count < 2
            && (low.contains("blender")
                || low.contains("houdini")
                || low.contains("maya")
                || low.contains("unreal")
                || low.contains("mcp")
                || low.contains("rust")
                || low.contains("3d"));

        if actionable {
            proposal_count += 1;
            let prop_id = format!("proposal_{repo_id}");
            let desc_short: String = desc.chars().take(88).collect();
            items.push(FeedCuratedItem {
                id: prop_id.clone(),
                source_kind: "proposal".to_string(),
                topic_tag,
                title: format!("我能拆解 {repo_name} 的核心设计并评估接入本地 DCC 管线"),
                summary_before_link: "我能直接读取 ".to_string(),
                link_text: full_name.to_string(),
                link_url: html_url.clone(),
                summary_after_link: format!(
                    "（{lang} · ★ {stars}）的仓库结构与实现细节（“{desc_short}”），整理出能否搬进我们本地 DCC-MCP 工作流的结论与最小落地形态。"
                ),
                published_at: pushed_at,
                cover_image_url: None,
                package_card: None,
                metrics: FeedMetrics {
                    stars: Some(stars),
                    language: Some(lang.to_string()),
                    source: Some("DCC Buddy Proposal".to_string()),
                    ..FeedMetrics::default()
                },
                action_kind: "do_it".to_string(),
                action_label: "Let's do it".to_string(),
                chat_prompt: format!(
                    "请帮我深入调研 GitHub 仓库 {full_name} ({html_url}) 的核心架构与关键实现，评估它有哪些设计可以借鉴或直接接入我们当前的 DCC-MCP / CueMesh 本地工作流。"
                ),
                liked: liked_set.contains(prop_id.as_str()),
            });
        } else {
            let gh_id = format!("gh_{repo_id}");
            let title_desc: String = desc.chars().take(62).collect();
            items.push(FeedCuratedItem {
                id: gh_id.clone(),
                source_kind: "github".to_string(),
                topic_tag,
                title: format!("{repo_name}：{title_desc}"),
                summary_before_link: "GitHub 热门更新 ".to_string(),
                link_text: full_name.to_string(),
                link_url: html_url.clone(),
                summary_after_link: format!("（{lang} · ★ {stars}）：{desc}"),
                published_at: pushed_at,
                cover_image_url: Some(format!("https://opengraph.githubassets.com/1/{full_name}")),
                package_card: None,
                metrics: FeedMetrics {
                    stars: Some(stars),
                    language: Some(lang.to_string()),
                    source: Some("GitHub".to_string()),
                    ..FeedMetrics::default()
                },
                action_kind: "discuss".to_string(),
                action_label: "Discuss".to_string(),
                chat_prompt: format!(
                    "我们来聊聊 GitHub 上的 {full_name} ({html_url})：{desc}。它解决了什么痛点，对我们的 3D / Agent 工具链有什么启发？"
                ),
                liked: liked_set.contains(gh_id.as_str()),
            });
        }
    }

    for hit in hn_stories.rows.into_iter().take(6) {
        let Some(object_id) = hit.get("objectID").and_then(Value::as_str) else {
            continue;
        };
        let Some(title) = hit.get("title").and_then(Value::as_str) else {
            continue;
        };
        let target_url = hit
            .get("url")
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
            .map(ToString::to_string)
            .unwrap_or_else(|| format!("https://news.ycombinator.com/item?id={object_id}"));
        let domain = Url::parse(&target_url)
            .ok()
            .and_then(|u| {
                u.host_str()
                    .map(|h| h.trim_start_matches("www.").to_string())
            })
            .unwrap_or_else(|| "news.ycombinator.com".to_string());
        let points = hit.get("points").and_then(Value::as_u64).unwrap_or(0);
        let comments = hit.get("num_comments").and_then(Value::as_u64).unwrap_or(0);
        let author = hit.get("author").and_then(Value::as_str).unwrap_or("hn");
        let created_at = hit
            .get("created_at")
            .and_then(Value::as_str)
            .unwrap_or(&now_iso)
            .to_string();

        let hn_id = format!("hn_{object_id}");
        let topic_tag = classify_topic_against_tags(title, &prefs.topic_tags);
        items.push(FeedCuratedItem {
            id: hn_id.clone(),
            source_kind: "hn".to_string(),
            topic_tag,
            title: title.to_string(),
            summary_before_link: "来自 ".to_string(),
            link_text: domain.clone(),
            link_url: target_url.clone(),
            summary_after_link: format!(
                " 的技术社区热议（{points} points · {comments} 条讨论），关联你的动态标签偏好自动聚合。"
            ),
            published_at: created_at,
            cover_image_url: None,
            package_card: Some(FeedPackageCard {
                name: title.to_string(),
                author: format!("@{author}"),
                version: format!("{points} pts"),
                summary: format!("{domain} · Hacker News 实时讨论 ({comments} comments)"),
                meta: domain,
            }),
            metrics: FeedMetrics {
                points: Some(points),
                comments: Some(comments),
                source: Some("Hacker News".to_string()),
                ..FeedMetrics::default()
            },
            action_kind: "discuss".to_string(),
            action_label: "Discuss".to_string(),
            chat_prompt: format!(
                "请帮我解读这篇技术动态：《{title}》({target_url})，总结核心观点以及对我们日常开发或 DCC 创作工作流的实际影响。"
            ),
            liked: liked_set.contains(hn_id.as_str()),
        });
    }

    Ok(items)
}

fn discard_if_query_plan_changed(
    used_queries: &Result<DerivedFeedQueries, FeedFailure>,
    latest_prefs: &FeedPreferences,
    result: Result<Vec<FeedCuratedItem>, FeedFailure>,
) -> Result<Vec<FeedCuratedItem>, FeedFailure> {
    let latest_queries = plan_feed_queries(latest_prefs);
    if result.is_ok() && latest_queries != *used_queries {
        return Err(latest_queries.err().unwrap_or(FeedFailure::AllFailed));
    }
    result
}

fn finish_feed_refresh(
    prefs: FeedPreferences,
    cached: Option<FeedCacheFile>,
    inherited: bool,
    result: Result<Vec<FeedCuratedItem>, FeedFailure>,
    save: impl FnOnce(&FeedCacheFile),
) -> (FeedResponse, Vec<FeedCuratedItem>) {
    let failure = result.as_ref().err().copied();
    let from_cache = failure.is_some() && cached.is_some();
    let (previous_time, previous_items) = cached
        .map(|cache| (cache.fetched_at, cache.items))
        .unwrap_or_default();
    let (fetched_at, items, added) = match result {
        Err(_) => (previous_time, previous_items, Vec::new()),
        Ok(fresh) => {
            // A valid empty search is still a successful check. Keep history and
            // advance the check time independently of the number of additions.
            let fetched_at = Utc::now().to_rfc3339();
            let (items, added) = merge_feed_items(previous_items, fresh, &prefs);
            save(&FeedCacheFile {
                fetched_at: fetched_at.clone(),
                preferences: Some(prefs.clone()),
                items: items.clone(),
            });
            (fetched_at, items, added)
        }
    };
    let response = FeedResponse {
        ok: failure.is_none(),
        unavailable: failure == Some(FeedFailure::NoSources),
        error: failure.map(|reason| match reason {
            FeedFailure::NoSources => "No curated feed sources configured".to_string(),
            FeedFailure::AllFailed => "All curated feed requests failed".to_string(),
        }),
        fetched_at,
        from_cache,
        inherited_from_legacy: inherited,
        fresh_count: added.len(),
        total_cached_count: items.len(),
        preferences: prefs,
        items,
    };
    (response, added)
}

pub async fn get_or_refresh_feed(force: bool) -> Result<FeedResponse, String> {
    let (prefs, inherited_prefs) = load_feed_preferences();
    let (cached_opt, inherited_cache) = load_feed_cache();
    let inherited = inherited_prefs || inherited_cache;
    let queries = plan_feed_queries(&prefs);

    if !force && queries.is_ok() {
        if let Some(cache) = cached_opt.as_ref() {
            if !cache.items.is_empty() {
                let age_secs = (Utc::now().timestamp_millis()
                    - parse_rfc3339_millis(&cache.fetched_at))
                    / 1000;
                if age_secs < CACHE_TTL_SECONDS {
                    let (merged, _) = merge_feed_items(cache.items.clone(), Vec::new(), &prefs);
                    let total = merged.len();
                    return Ok(FeedResponse {
                        ok: true,
                        unavailable: false,
                        error: None,
                        fetched_at: cache.fetched_at.clone(),
                        from_cache: true,
                        inherited_from_legacy: inherited,
                        fresh_count: 0,
                        total_cached_count: total,
                        preferences: prefs,
                        items: merged,
                    });
                }
            }
        }
    }

    let used_queries = queries.clone();
    let result = match queries {
        Ok(queries) => fetch_live_items(&prefs, &queries).await,
        Err(reason) => Err(reason),
    };
    // A refresh may have outlived a subscription edit or deletion. If the
    // saved query plan changed in flight, discard the fetched items rather
    // than saving stale results under a fresh timestamp.
    let latest_prefs = load_feed_preferences().0;
    let result = discard_if_query_plan_changed(&used_queries, &latest_prefs, result);
    let (mut response, newly_added) =
        finish_feed_refresh(latest_prefs, cached_opt, inherited, result, |cache| {
            let _ = save_feed_cache(cache);
        });

    // Optional automatic push of newly collected items to subscribed IM channels
    let prefs = &response.preferences;
    if response.ok
        && prefs.subscriptions.enabled
        && prefs.subscriptions.auto_push_on_refresh
        && channel_bindings::allows_subscription_push()
        && !prefs.subscriptions.channel_ids.is_empty()
        && !newly_added.is_empty()
    {
        let _ = dispatch_items_to_channels(&newly_added, prefs, None, None, None).await;
        response.preferences = load_feed_preferences().0;
    }

    Ok(response)
}

pub fn toggle_feed_like_local(id: &str) -> Result<Value, String> {
    let clean = id.trim();
    if clean.is_empty() {
        return Err("feed item id is required".to_string());
    }
    let guard = lock_feed_state();
    let (mut prefs, _) = read_feed_preferences_locked();
    let liked = if prefs.liked_ids.iter().any(|x| x == clean) {
        prefs.liked_ids.retain(|x| x != clean);
        false
    } else {
        prefs.liked_ids.push(clean.to_string());
        true
    };
    write_feed_preferences_locked(&prefs)?;
    drop(guard);

    if let (Some(mut cache), _) = load_feed_cache() {
        for item in &mut cache.items {
            if item.id == clean {
                item.liked = liked;
            }
        }
        cache.preferences = Some(prefs.clone());
        let _ = save_feed_cache(&cache);
    }

    Ok(json!({
        "ok": true,
        "id": clean,
        "liked": liked,
        "likedIds": prefs.liked_ids,
    }))
}

// ============================================================================
// Shared IM Bot Channel Bindings & Outbound Multi-Channel Delivery
// (Reused across WeCom / WeChat / Feishu / DingTalk / Webhook)
// ============================================================================

mod channel_bindings;
#[cfg(test)]
mod channel_tests;
mod channel_transport;

use channel_bindings::{require_local_workbench, ChannelFiles};
pub use channel_transport::deliver_message_to_binding;

pub fn normalize_platform(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "feishu" | "lark" => "feishu".to_string(),
        "dingtalk" | "ding" => "dingtalk".to_string(),
        "wecom" | "qywx" | "wxwork" => "wecom".to_string(),
        "wechat" | "wx" | "weixin" => "wechat".to_string(),
        "webhook" => "webhook".to_string(),
        _ => "unknown".to_string(),
    }
}

pub fn load_bot_bindings_local() -> Vec<BotChannelBinding> {
    ChannelFiles::local().load().unwrap_or_default()
}

pub fn upsert_bot_binding_local(payload: &Value) -> Result<Vec<BotChannelBinding>, String> {
    ChannelFiles::local().save(payload)
}

fn upsert_bot_binding(list: &mut Vec<BotChannelBinding>, payload: &Value) {
    let nonempty = |key: &str| {
        payload
            .get(key)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
    };
    let requested_id = nonempty("id");
    let existing = requested_id.and_then(|id| list.iter_mut().find(|row| row.id == id));
    let platform = payload
        .get("platform")
        .and_then(Value::as_str)
        .map(normalize_platform)
        .or_else(|| existing.as_ref().map(|row| row.platform.clone()))
        .unwrap_or_else(|| "feishu".to_string());
    let id = requested_id.map(ToString::to_string).unwrap_or_else(|| {
        format!(
            "bot_{}_{}",
            platform,
            &Uuid::new_v4().simple().to_string()[..8]
        )
    });
    let agent_id = nonempty("agentId")
        .map(ToString::to_string)
        .or_else(|| existing.as_ref().map(|row| row.agent_id.clone()))
        .unwrap_or_else(default_agent_id);
    let bot_name = nonempty("botName")
        .map(ToString::to_string)
        .or_else(|| existing.as_ref().map(|row| row.bot_name.clone()))
        .unwrap_or_else(|| format!("{agent_id} · {}", platform.to_uppercase()));
    let webhook_url = payload
        .get("webhookUrl")
        .and_then(Value::as_str)
        .map(str::trim)
        .map(ToString::to_string)
        .unwrap_or_else(|| {
            existing
                .as_ref()
                .map(|e| e.webhook_url.clone())
                .unwrap_or_default()
        });
    let cuemesh_channel_id = match payload.get("cuemeshChannelId") {
        Some(value) => value
            .as_str()
            .map(str::trim)
            .filter(|id| !id.is_empty())
            .map(str::to_owned),
        None => existing.as_ref().and_then(|e| e.cuemesh_channel_id.clone()),
    };
    let channel_changed = existing
        .as_ref()
        .is_some_and(|row| row.cuemesh_channel_id != cuemesh_channel_id);

    let record = BotChannelBinding {
        id: id.clone(),
        reply_revision: Some(Uuid::new_v4().to_string()),
        agent_id,
        platform,
        bot_name,
        cuemesh_channel_id,
        app_id: payload
            .get("appId")
            .and_then(Value::as_str)
            .unwrap_or_else(|| existing.as_ref().map(|e| e.app_id.as_str()).unwrap_or(""))
            .trim()
            .to_string(),
        webhook_url: webhook_url.clone(),
        secret_sign: payload
            .get("secretSign")
            .and_then(Value::as_str)
            .unwrap_or_else(|| {
                existing
                    .as_ref()
                    .map(|e| e.secret_sign.as_str())
                    .unwrap_or("")
            })
            .trim()
            .to_string(),
        verification_token: payload
            .get("verificationToken")
            .and_then(Value::as_str)
            .unwrap_or_else(|| {
                existing
                    .as_ref()
                    .map(|e| e.verification_token.as_str())
                    .unwrap_or("")
            })
            .trim()
            .to_string(),
        enabled: payload
            .get("enabled")
            .and_then(Value::as_bool)
            .or_else(|| existing.as_ref().map(|row| row.enabled))
            .unwrap_or(true),
        auto_reply: payload
            .get("autoReply")
            .and_then(Value::as_bool)
            .or_else(|| existing.as_ref().map(|row| row.auto_reply))
            .unwrap_or(true),
        callback_url: payload
            .get("callbackUrl")
            .and_then(Value::as_str)
            .map(ToString::to_string)
            .or_else(|| existing.as_ref().map(|e| e.callback_url.clone()))
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| format!("http://127.0.0.1:7474/api/v1/channels/{id}/ingress")),
        // A WeCom websocket reply needs the session of the active inbound
        // conversation. Follow the write-only field convention: omit the key
        // to retain the stored value, pass "" to clear an expired session.
        session_id: {
            let supplied = payload
                .get("sessionId")
                .or_else(|| payload.get("session_id"))
                .and_then(Value::as_str);
            match supplied {
                Some(raw) => {
                    let trimmed = raw.trim();
                    if trimmed.is_empty() {
                        None
                    } else {
                        Some(trimmed.to_string())
                    }
                }
                None if channel_changed => None,
                None => existing.as_ref().and_then(|e| e.session_id.clone()),
            }
        },
        last_run_id: existing.as_ref().and_then(|e| e.last_run_id.clone()),
        last_status: Some(if !webhook_url.is_empty() {
            "ready".to_string()
        } else {
            "local_only".to_string()
        }),
        last_triggered_at: existing.as_ref().and_then(|e| e.last_triggered_at.clone()),
    };

    if let Some(slot) = existing {
        *slot = record;
    } else {
        list.push(record);
    }
}

pub fn delete_bot_binding_local(binding_id: &str) -> Result<Vec<BotChannelBinding>, String> {
    let files = ChannelFiles::local();
    let _guard = lock_feed_state();
    inherit_legacy_file_if_missing(&files.preferences, "feed-preferences.json");
    files.delete_locked(binding_id)
}

fn validate_outbound_webhook_url(raw: &str) -> Result<Url, String> {
    let parsed = Url::parse(raw.trim()).map_err(|_| "Invalid webhook URL".to_string())?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("webhook URL must use http:// or https://".to_string());
    }
    if !parsed.username().is_empty() || parsed.password().is_some() || parsed.fragment().is_some() {
        return Err("Webhook URLs cannot contain user info or fragments".into());
    }
    if let Some(host) = parsed.host_str() {
        let lower = host
            .trim_end_matches('.')
            .trim_matches(['[', ']'])
            .to_ascii_lowercase();
        if matches!(
            lower.as_str(),
            "169.254.169.254" | "metadata.google.internal" | "metadata.goog" | "fd00:ec2::254"
        ) {
            return Err("blocked metadata host in webhook URL".to_string());
        }
    }
    Ok(parsed)
}

fn compute_hmac_sha256_b64(key: &[u8], data: &[u8]) -> Result<String, String> {
    let mut mac =
        HmacSha256::new_from_slice(key).map_err(|e| format!("HMAC initialization failed: {e}"))?;
    mac.update(data);
    Ok(base64::engine::general_purpose::STANDARD.encode(mac.finalize().into_bytes()))
}

pub fn build_platform_outbound_payload(
    binding: &BotChannelBinding,
    title: &str,
    markdown_body: &str,
) -> Result<(String, Value), String> {
    let platform = normalize_platform(&binding.platform);
    if platform == "unknown" {
        return Err("Unsupported bot platform".into());
    }
    if matches!(platform.as_str(), "feishu" | "dingtalk") && binding.secret_sign == "sealed" {
        return Err("Webhook signing key unavailable".into());
    }
    let mut target_url = validate_outbound_webhook_url(&binding.webhook_url)?;

    if platform == "dingtalk" {
        if !binding.secret_sign.is_empty() {
            let timestamp = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_millis())
                .unwrap_or(0);
            let to_sign = format!("{timestamp}\n{}", binding.secret_sign);
            let sign = compute_hmac_sha256_b64(binding.secret_sign.as_bytes(), to_sign.as_bytes())?;
            target_url
                .query_pairs_mut()
                .append_pair("timestamp", &timestamp.to_string())
                .append_pair("sign", &sign);
        }
        let body = json!({
            "msgtype": "markdown",
            "markdown": {
                "title": title,
                "text": format!("### {title}\n\n{markdown_body}")
            }
        });
        return Ok((target_url.into(), body));
    }

    if platform == "feishu" {
        let mut body = json!({
            "msg_type": "interactive",
            "card": {
                "header": {
                    "title": {
                        "tag": "plain_text",
                        "content": title
                    }
                },
                "elements": [
                    {
                        "tag": "markdown",
                        "content": markdown_body
                    }
                ]
            }
        });
        if !binding.secret_sign.is_empty() {
            let ts = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_secs())
                .unwrap_or(0);
            let key = format!("{ts}\n{}", binding.secret_sign);
            let sign = compute_hmac_sha256_b64(key.as_bytes(), b"")?;
            if let Some(obj) = body.as_object_mut() {
                obj.insert("timestamp".to_string(), json!(ts.to_string()));
                obj.insert("sign".to_string(), json!(sign));
            }
        }
        return Ok((target_url.into(), body));
    }

    if platform == "wecom" {
        let body = json!({
            "msgtype": "markdown",
            "markdown": {
                "content": format!("### {title}\n{markdown_body}")
            }
        });
        return Ok((target_url.into(), body));
    }

    if platform == "wechat" {
        let body = json!({
            "msgtype": "markdown",
            "title": title,
            "text": format!("{title}\n\n{markdown_body}"),
            "markdown": {
                "title": title,
                "content": format!("### {title}\n\n{markdown_body}")
            }
        });
        return Ok((target_url.into(), body));
    }

    let body = json!({
        "channel_id": binding.id,
        "platform": platform,
        "title": title,
        "text": format!("{title}\n\n{markdown_body}"),
        "markdown": markdown_body
    });
    Ok((target_url.into(), body))
}

pub fn format_feed_digest_markdown(items: &[FeedCuratedItem], limit: usize) -> (String, String) {
    let take_n = limit.clamp(1, 20).min(items.len());
    let title = format!("DCC Buddy 动态订阅速递（{} 条精选）", take_n);
    let mut lines = Vec::new();
    for (idx, item) in items.iter().take(take_n).enumerate() {
        lines.push(format!(
            "{}. **[{}]** [{}]({})",
            idx + 1,
            item.topic_tag,
            item.title,
            item.link_url
        ));
        let summary = format!(
            "{}{}{}",
            item.summary_before_link, item.link_text, item.summary_after_link
        );
        let compact: String = summary.chars().take(120).collect();
        if !compact.trim().is_empty() {
            lines.push(format!("   {}", compact.trim()));
        }
    }
    (title, lines.join("\n"))
}

fn still_subscribed(
    id: &str,
    planned: &FeedSubscriptionConfig,
    current: &FeedSubscriptionConfig,
) -> bool {
    current.channel_ids.iter().any(|channel| channel == id)
        && current.enabled == planned.enabled
        && current.auto_push_on_refresh == planned.auto_push_on_refresh
        && current.topic_ids == planned.topic_ids
        && current.max_items_per_push == planned.max_items_per_push
}

fn feed_dispatch_target<'a>(
    id: &str,
    planned: &'a [BotChannelBinding],
    current: &[BotChannelBinding],
) -> Result<&'a BotChannelBinding, (&'static str, String)> {
    let mut before = planned.iter().filter(|row| row.id == id);
    let mut now = current.iter().filter(|row| row.id == id);
    let targets = (before.next(), now.next());
    if before.next().is_some() || now.next().is_some() {
        return Err(("ambiguous", "Ambiguous channel binding".into()));
    }
    match targets {
        (Some(old), Some(new)) if !old.enabled || !new.enabled => {
            Err(("disabled", "Channel binding disabled".into()))
        }
        (Some(old), Some(new)) if old == new => Ok(old),
        (Some(_), Some(_)) => Err(("changed", "Channel binding changed".into())),
        _ => Err(("missing", "Channel binding not found".into())),
    }
}

fn prepare_feed_digest(
    items: &[FeedCuratedItem],
    prefs: &FeedPreferences,
    topic_filter: Option<&str>,
    limit: Option<usize>,
) -> Result<(String, String, usize), String> {
    let topic_set: BTreeSet<String> = if let Some(tf) = topic_filter {
        if tf.trim().is_empty() || tf == "全部" {
            BTreeSet::new()
        } else {
            BTreeSet::from([tf.trim().to_string()])
        }
    } else {
        prefs.subscriptions.topic_ids.iter().cloned().collect()
    };

    let selected: Vec<FeedCuratedItem> = items
        .iter()
        .filter(|item| topic_set.is_empty() || topic_set.contains(&item.topic_tag))
        .cloned()
        .collect();
    if selected.is_empty() {
        return Err("当前暂无可推送的动态条目，请先刷新动态流".to_string());
    }

    let push_limit = limit
        .unwrap_or(prefs.subscriptions.max_items_per_push)
        .min(20);
    if push_limit == 0 {
        return Err("No feed items selected".into());
    }
    let (title, body) = format_feed_digest_markdown(&selected, push_limit);
    Ok((title, body, selected.len().min(push_limit)))
}

// Preserve the latest configuration, including fields unknown to this client.
// Never write a delivery result into a replacement binding or a newer status.
fn record_feed_dispatch(
    bindings_path: &Path,
    prefs_path: &Path,
    attempts: &[(&BotChannelBinding, bool, String)],
    subscriptions: &FeedSubscriptionConfig,
    dispatched_at: &str,
) -> std::io::Result<()> {
    if attempts.is_empty() {
        return Ok(());
    }
    let _guard = lock_feed_state();
    let mut rows: Vec<Value> = serde_json::from_slice(&fs::read(bindings_path)?)?;
    let mut changed = false;
    for (expected, delivered, triggered_at) in attempts.iter().rev() {
        let mut matches = rows.iter_mut().filter(|row| row["id"] == expected.id);
        if let (Some(row), None) = (matches.next(), matches.next()) {
            let current: BotChannelBinding = serde_json::from_value(row.clone())?;
            if current.enabled && &current == *expected {
                row["lastTriggeredAt"] = json!(triggered_at);
                row["lastStatus"] = Value::String(if *delivered {
                    "feed_dispatched".to_string()
                } else {
                    "dispatch_failed".to_string()
                });
                changed = true;
            }
        }
    }
    if changed {
        fs::write(bindings_path, serde_json::to_vec_pretty(&rows)?)?;
        let mut prefs: Value = serde_json::from_slice(&fs::read(prefs_path)?)?;
        let current: FeedSubscriptionConfig =
            serde_json::from_value(prefs["subscriptions"].clone())?;
        if &current == subscriptions {
            prefs["subscriptions"]["lastDispatchedAt"] = json!(dispatched_at);
            fs::write(prefs_path, serde_json::to_vec_pretty(&prefs)?)?;
        }
    }
    Ok(())
}

pub async fn dispatch_items_to_channels(
    items: &[FeedCuratedItem],
    prefs: &FeedPreferences,
    channel_ids: Option<Vec<String>>,
    topic_filter: Option<String>,
    limit: Option<usize>,
) -> Result<FeedDispatchReport, String> {
    dispatch_digest(
        &ChannelFiles::local(),
        items,
        prefs,
        channel_ids,
        topic_filter,
        limit,
        None,
    )
    .await
}

async fn dispatch_digest(
    files: &ChannelFiles,
    items: &[FeedCuratedItem],
    prefs: &FeedPreferences,
    channel_ids: Option<Vec<String>>,
    topic_filter: Option<String>,
    limit: Option<usize>,
    cuemesh_base_url: Option<&str>,
) -> Result<FeedDispatchReport, String> {
    // An explicit empty selection must never expand to the saved subscription.
    let subscribed = channel_ids.is_none();
    let target_ids = channel_ids.unwrap_or_else(|| prefs.subscriptions.channel_ids.clone());

    if target_ids.is_empty() {
        return Err(
            "请先在设置中勾选至少一个已绑定的推送通道（企微 / 微信 / 飞书 / 钉钉）".to_string(),
        );
    }

    let (title, body, item_count) =
        prepare_feed_digest(items, prefs, topic_filter.as_deref(), limit)?;
    let planned = files.load()?;
    let mut results = Vec::new();
    let mut attempts = Vec::new();

    let mut visited = BTreeSet::new();
    for cid in &target_ids {
        if !visited.insert(cid) {
            continue;
        }
        let target = {
            let _guard = lock_feed_state();
            if subscribed && !files.still_subscribed_locked(cid, &prefs.subscriptions) {
                Err(("changed", "Feed subscription changed".into()))
            } else {
                match files.read_locked() {
                    Ok(current) => feed_dispatch_target(cid, &planned, &current),
                    Err(error) => Err(("unavailable", error)),
                }
            }
        };
        match target {
            Ok(binding) => {
                let result =
                    deliver_message_to_binding(binding, &title, &body, cuemesh_base_url).await;
                attempts.push((binding, result.delivered, Utc::now().to_rfc3339()));
                results.push(result);
            }
            Err((transport, error)) => results.push(ChannelDispatchResult {
                binding_id: cid.clone(),
                bot_name: cid.clone(),
                platform: "unknown".to_string(),
                delivered: false,
                http_status: None,
                transport: transport.to_string(),
                error: Some(error),
            }),
        }
    }

    let dispatched_at = Utc::now().to_rfc3339();
    let _ = record_feed_dispatch(
        &files.bindings,
        &files.preferences,
        &attempts,
        &prefs.subscriptions,
        &dispatched_at,
    );
    let ok = results.iter().any(|r| r.delivered);
    Ok(FeedDispatchReport {
        ok,
        dispatched_at,
        item_count,
        results,
    })
}

// ============================================================================
// Tauri Commands
// ============================================================================

#[tauri::command]
pub async fn get_feed(
    webview: tauri::Webview,
    force: Option<bool>,
) -> Result<FeedResponse, String> {
    // A refresh can also deliver a subscribed digest.
    require_local_workbench(&webview)?;
    channel_bindings::workbench_refresh(force.unwrap_or(false)).await
}

#[tauri::command]
pub async fn refresh_feed(
    webview: tauri::Webview,
    patch: Option<Value>,
) -> Result<FeedResponse, String> {
    require_local_workbench(&webview)?;
    if let Some(p) = patch {
        let _ = apply_feed_preferences_patch(&p)?;
    }
    channel_bindings::workbench_refresh(true).await
}

#[tauri::command]
pub async fn update_feed_preferences(
    webview: tauri::Webview,
    patch: Value,
) -> Result<FeedResponse, String> {
    require_local_workbench(&webview)?;
    let should_refresh = patch
        .get("refresh")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    apply_feed_preferences_patch(&patch)?;
    channel_bindings::workbench_refresh(should_refresh).await
}

#[tauri::command]
pub fn toggle_feed_like(id: String) -> Result<Value, String> {
    toggle_feed_like_local(&id)
}

// The disk model also powers delivery. Project only at the WebView boundary
// so serializing a private record for storage never erases its credentials.
fn bot_binding_views(rows: Vec<BotChannelBinding>) -> Vec<Value> {
    rows.into_iter()
        .map(|row| {
            let channel = row.cuemesh_channel_id.as_ref().unwrap_or(&row.id);
            let callback = Url::parse(&row.callback_url)
                .ok()
                .filter(|url| {
                    matches!(url.scheme(), "http" | "https")
                        && url.username().is_empty()
                        && url.password().is_none()
                        && url.query().is_none()
                        && url.fragment().is_none()
                        && row.callback_url != row.webhook_url
                        && (url.path() == format!("/api/v1/channels/{channel}/ingress")
                            || url.path()
                                == format!("/api/bot-bindings/{}/{}/webhook", row.id, row.platform))
                })
                .map(|url| url.to_string())
                .unwrap_or_default();
            json!({
                "id": row.id, "agentId": row.agent_id, "platform": row.platform,
                "botName": row.bot_name, "cuemeshChannelId": row.cuemesh_channel_id,
                "enabled": row.enabled, "autoReply": row.auto_reply, "callbackUrl": callback,
                "sessionId": row.session_id, "lastRunId": row.last_run_id,
                "lastStatus": row.last_status.as_deref().filter(|status| matches!(*status,
                    "ready" | "unconfigured" | "local_only" | "feed_dispatched" | "dispatch_failed" |
                    "queued" | "running" | "retry_wait" | "cancel_requested" | "cancelled" | "completed" | "failed")),
                "lastTriggeredAt": row.last_triggered_at,
            })
        })
        .collect()
}

#[tauri::command]
pub fn list_bot_bindings(webview: tauri::Webview) -> Result<Vec<Value>, String> {
    require_local_workbench(&webview)?;
    Ok(bot_binding_views(load_bot_bindings_local()))
}

#[tauri::command]
pub fn save_bot_binding(webview: tauri::Webview, binding: Value) -> Result<Vec<Value>, String> {
    require_local_workbench(&webview)?;
    upsert_bot_binding_local(&binding).map(bot_binding_views)
}

#[tauri::command]
pub fn delete_bot_binding(
    webview: tauri::Webview,
    binding_id: String,
) -> Result<Vec<Value>, String> {
    require_local_workbench(&webview)?;
    delete_bot_binding_local(binding_id.trim()).map(bot_binding_views)
}

#[tauri::command]
pub async fn dispatch_feed_to_channels(
    webview: tauri::Webview,
    channel_ids: Option<Vec<String>>,
    topic_filter: Option<String>,
    limit: Option<usize>,
) -> Result<FeedDispatchReport, String> {
    require_local_workbench(&webview)?;
    if channel_ids.as_ref().is_some_and(Vec::is_empty) || limit == Some(0) {
        return Err("No feed items or channels selected".into());
    }
    let (cache_opt, _) = load_feed_cache();
    let items = if let Some(cache) = cache_opt.filter(|c| !c.items.is_empty()) {
        cache.items
    } else {
        let response = get_or_refresh_feed(true).await?;
        if !response.ok {
            return Err(response
                .error
                .unwrap_or_else(|| "Feed refresh failed".to_string()));
        }
        response.items
    };
    let (prefs, _) = load_feed_preferences();
    dispatch_items_to_channels(&items, &prefs, channel_ids, topic_filter, limit).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::extract::State;
    use axum::routing::post;
    use axum::{Json, Router};
    use std::net::{IpAddr, Ipv4Addr, SocketAddr};
    use std::sync::{Arc, Mutex};
    use tokio::net::TcpListener;

    static TEST_ENV_LOCK: Mutex<()> = Mutex::new(());

    #[test]
    fn binding_upsert_persists_and_retains_active_session_id() {
        let mut rows = Vec::new();
        upsert_bot_binding(
            &mut rows,
            &json!({
                "id": "wecom_chat",
                "platform": "wecom",
                "botName": "WeCom bot",
                "sessionId": " ses_live_1 "
            }),
        );
        assert_eq!(rows[0].session_id.as_deref(), Some("ses_live_1"));

        // Partial edits with no session field must retain the stored session.
        upsert_bot_binding(&mut rows, &json!({"id": "wecom_chat", "enabled": false}));
        assert_eq!(rows[0].session_id.as_deref(), Some("ses_live_1"));

        // An explicit empty session clears it (e.g. reply context expired).
        upsert_bot_binding(&mut rows, &json!({"id": "wecom_chat", "sessionId": ""}));
        assert_eq!(rows[0].session_id, None);
    }

    #[tokio::test]
    async fn wecom_channel_dispatch_without_session_fails_fast_with_actionable_error() {
        let binding: BotChannelBinding = serde_json::from_value(json!({
            "id": "wecom_chat",
            "platform": "wecom",
            "botName": "WeCom bot",
            "sessionId": null
        }))
        .unwrap();
        let result = deliver_message_to_binding(&binding, "title", "body", None).await;
        assert!(!result.delivered);
        assert_eq!(result.http_status, None);
        assert_eq!(result.transport, "cuemesh-channel");
        assert!(result
            .error
            .as_deref()
            .is_some_and(|e| e.contains("session_id") && e.contains("webhook")));
    }

    #[test]
    fn partial_binding_edits_keep_the_destination_and_custom_name() {
        let mut rows = Vec::new();
        upsert_bot_binding(
            &mut rows,
            &json!({"id": "a", "platform": "qywx", "agentId": "artist", "botName": "Studio"}),
        );
        let revision = rows[0].reply_revision.clone();
        upsert_bot_binding(&mut rows, &json!({"id": " a ", "enabled": false}));
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].platform, "wecom");
        assert_eq!(rows[0].agent_id, "artist");
        assert_eq!(rows[0].bot_name, "Studio");
        assert!(!rows[0].enabled);
        assert_ne!(rows[0].reply_revision, revision);
    }

    #[test]
    fn feed_dispatch_respects_disabled_bindings_and_subscription_changes() {
        let mut rows = Vec::new();
        upsert_bot_binding(
            &mut rows,
            &json!({"id": "a", "enabled": false, "autoReply": false}),
        );
        upsert_bot_binding(&mut rows, &json!({"id": "a", "botName": "Edited"}));
        assert!(!rows[0].enabled);
        assert!(!rows[0].auto_reply);
        let planned = FeedSubscriptionConfig {
            enabled: true,
            auto_push_on_refresh: true,
            channel_ids: vec!["a".into(), "b".into()],
            ..Default::default()
        };
        let mut current = planned.clone();
        current.channel_ids.remove(0);
        assert!(!still_subscribed("a", &planned, &current));
        assert!(still_subscribed("b", &planned, &current));
        current.enabled = false;
        assert!(!still_subscribed("b", &planned, &current));
    }

    #[test]
    fn feed_dispatch_rejects_duplicate_ids_and_recreated_grants() {
        let payload = json!({"id": "a", "platform": "wecom", "enabled": true});
        let mut rows = Vec::new();
        upsert_bot_binding(&mut rows, &payload);
        let original = rows.clone();
        rows.push(rows[0].clone());
        assert!(matches!(
            feed_dispatch_target("a", &original, &rows),
            Err(("ambiguous", _))
        ));
        rows.clear();
        upsert_bot_binding(&mut rows, &payload);
        assert!(matches!(
            feed_dispatch_target("a", &original, &rows),
            Err(("changed", _))
        ));
    }

    #[test]
    fn feed_dispatch_checks_pending_targets_again_after_each_wait() {
        let mut row: BotChannelBinding = serde_json::from_value(json!({
            "id": "a", "platform": "wecom", "botName": "Fixture", "secretSign": "fixture"
        }))
        .unwrap();
        let planned = [row.clone()];
        assert!(feed_dispatch_target("a", &planned, &planned).is_ok());
        assert!(matches!(
            feed_dispatch_target("a", &planned, &[]),
            Err(("missing", _))
        ));
        row.enabled = false;
        let disabled = [row.clone()];
        for (before, after) in [(&planned, &disabled), (&disabled, &planned)] {
            assert!(matches!(
                feed_dispatch_target("a", before, after),
                Err(("disabled", _))
            ));
        }
        row.enabled = true;
        row.secret_sign = "rotated".into();
        assert!(matches!(
            feed_dispatch_target("a", &planned, &[row]),
            Err(("changed", _))
        ));
    }

    #[test]
    fn feed_dispatch_merges_only_unchanged_rows_and_preserves_subscription_edits() {
        let dir = tempfile::tempdir().unwrap();
        let bindings = dir.path().join("bot-bindings.json");
        let prefs = dir.path().join("feed-preferences.json");
        let fixture = |id: &str| json!({"id": id, "platform": "wecom", "botName": "Fixture"});
        let ids = ["deleted", "rebound", "disabled", "newer", "ok", "err"];
        let planned: Vec<BotChannelBinding> = ids
            .iter()
            .map(|id| serde_json::from_value(fixture(id)).unwrap())
            .collect();
        let at = "2026-12-09T08:00:00Z";
        let attempts: Vec<_> = planned
            .iter()
            .map(|row| (row, row.id != "err", at.to_string()))
            .collect();
        let subscriptions = FeedSubscriptionConfig {
            enabled: true,
            channel_ids: planned.iter().map(|row| row.id.clone()).collect(),
            ..Default::default()
        };
        // Simulate saves and a deletion while delivery is suspended.
        let mut rows = json!([
            fixture("added"),
            fixture("rebound"),
            fixture("disabled"),
            fixture("newer"),
            fixture("ok"),
            fixture("err")
        ]);
        rows[1]["cuemeshChannelId"] = json!("replacement");
        rows[1]["verificationToken"] = json!("fixture");
        rows[2]["enabled"] = json!(false);
        rows[3]["lastStatus"] = json!("running");
        rows[4]["extra"] = json!("preserve");
        let edited = json!({"subscriptions": {"channelIds": ["added"]}, "likedIds": ["recent"]});
        fs::write(&bindings, rows.to_string()).unwrap();
        fs::write(&prefs, edited.to_string()).unwrap();

        record_feed_dispatch(&bindings, &prefs, &attempts, &subscriptions, at).unwrap();
        rows[4]["lastTriggeredAt"] = json!(at);
        rows[4]["lastStatus"] = json!("feed_dispatched");
        rows[5]["lastTriggeredAt"] = json!(at);
        rows[5]["lastStatus"] = json!("dispatch_failed");
        let read = |path: &Path| serde_json::from_slice::<Value>(&fs::read(path).unwrap()).unwrap();
        assert!(read(&bindings) == rows);
        assert_eq!(read(&prefs), edited);
    }

    #[test]
    fn feed_dispatch_updates_only_the_timestamp_in_current_preferences() {
        let dir = tempfile::tempdir().unwrap();
        let bindings = dir.path().join("bot-bindings.json");
        let prefs = dir.path().join("feed-preferences.json");
        let row: BotChannelBinding = serde_json::from_value(json!({
            "id": "a", "platform": "webhook", "botName": "Fixture"
        }))
        .unwrap();
        let subs = FeedSubscriptionConfig::default();
        let mut edited = json!({"subscriptions": subs, "likedIds": ["recent"], "other": 42});
        fs::write(&bindings, json!([row]).to_string()).unwrap();
        fs::write(&prefs, edited.to_string()).unwrap();
        let at = "2026-12-09T08:00:00Z";
        let attempts = [(&row, true, "2026-12-09T07:59:59Z".into())];
        record_feed_dispatch(&bindings, &prefs, &attempts, &subs, at).unwrap();
        edited["subscriptions"]["lastDispatchedAt"] = json!(at);
        let current: Value = serde_json::from_slice(&fs::read(prefs).unwrap()).unwrap();
        assert_eq!(current, edited);
    }

    fn sample_item(id: &str, title: &str, topic: &str, published_at: &str) -> FeedCuratedItem {
        FeedCuratedItem {
            id: id.to_string(),
            source_kind: "github".to_string(),
            topic_tag: topic.to_string(),
            title: title.to_string(),
            summary_before_link: "GitHub ".to_string(),
            link_text: format!("dcc-mcp/{id}"),
            link_url: format!("https://github.com/dcc-mcp/{id}"),
            summary_after_link: " active release".to_string(),
            published_at: published_at.to_string(),
            cover_image_url: None,
            package_card: None,
            metrics: FeedMetrics {
                stars: Some(128),
                language: Some("Rust".to_string()),
                source: Some("GitHub".to_string()),
                ..FeedMetrics::default()
            },
            action_kind: "discuss".to_string(),
            action_label: "Discuss".to_string(),
            chat_prompt: "Analyze".to_string(),
            liked: false,
        }
    }

    mod native_refresh {
        use super::*;

        const OLD: &str = "2025-01-01T00:00:00Z";

        fn history() -> FeedCacheFile {
            let mut item = sample_item("qa-old", "Cached article", "DCC & 3D AI", OLD);
            item.liked = true;
            FeedCacheFile {
                fetched_at: OLD.into(),
                preferences: None,
                items: vec![item],
            }
        }

        #[test]
        fn disabled_topics_do_not_reenable_default_queries_or_claim_success() {
            let mut prefs = FeedPreferences::default();
            for tag in &mut prefs.topic_tags {
                tag.enabled = false;
            }
            normalize_topic_tags(&mut prefs);
            let failure = plan_feed_queries(&prefs).unwrap_err();
            assert_eq!(failure, FeedFailure::NoSources);
            let (response, added) = finish_feed_refresh(prefs, None, false, Err(failure), |_| {
                panic!("no source must not write a cache")
            });
            assert!(!response.ok && response.unavailable);
            assert!(response.fetched_at.is_empty() && response.items.is_empty());
            assert!(!response.from_cache && added.is_empty());
            assert_eq!(
                response.error.as_deref(),
                Some("No curated feed sources configured")
            );
            assert!(plan_feed_queries(&FeedPreferences::default()).is_ok());
        }

        #[test]
        fn failed_or_invalid_sources_preserve_cold_and_stale_snapshots() {
            let prefs = FeedPreferences::default();
            let mut github = FeedBatch::default();
            let mut pypi = FeedBatch::default();
            let mut hn = FeedBatch::default();
            github.record(FeedSource::GitHub, Some((503, br#"{"items":[]}"#)));
            github.record(
                FeedSource::GitHub,
                Some((200, br#"{"items":[{"full_name":"missing-id"}]}"#)),
            );
            pypi.record(
                FeedSource::PyPi,
                Some((200, br#"{"info":{"name":"qa","version":""}}"#)),
            );
            hn.record(FeedSource::HackerNews, Some((200, b"invalid JSON")));
            hn.record(
                FeedSource::HackerNews,
                Some((200, br#"{"hits":[{"objectID":"42","title":"  "}]}"#)),
            );
            hn.record(FeedSource::HackerNews, None); // Timeout or unreadable body.
            let failure = assemble_live_items(&prefs, github, pypi, hn).unwrap_err();
            assert_eq!(failure, FeedFailure::AllFailed);

            for cache in [None, Some(history())] {
                let warm = cache.is_some();
                let (response, added) =
                    finish_feed_refresh(prefs.clone(), cache, warm, Err(failure), |_| {
                        panic!("a failed read must not replace the cache")
                    });
                assert!(!response.ok && !response.unavailable);
                assert_eq!(
                    response.error.as_deref(),
                    Some("All curated feed requests failed")
                );
                assert_eq!(response.fetched_at, if warm { OLD } else { "" });
                assert_eq!(response.from_cache, warm);
                let wire = serde_json::to_value(&response).unwrap();
                assert_eq!(wire["ok"], false);
                assert_eq!(wire["fromCache"], warm);
                assert_eq!(wire["fetchedAt"], if warm { OLD } else { "" });
                assert_eq!(response.inherited_from_legacy, warm);
                assert_eq!(response.total_cached_count, if warm { 1 } else { 0 });
                assert_eq!(response.fresh_count, 0);
                assert!(added.is_empty());
                if warm {
                    assert_eq!(response.items[0].id, "qa-old");
                    assert!(response.items[0].liked);
                }
            }
        }

        #[test]
        fn an_error_or_incomplete_search_is_not_a_verified_empty_page() {
            let mut github = FeedBatch::default();
            github.record(
                FeedSource::GitHub,
                Some((200, br#"{"items":[],"incomplete_results":true}"#)),
            );
            github.record(
                FeedSource::GitHub,
                Some((200, br#"{"items":[],"ok":false}"#)),
            );
            let mut hn = FeedBatch::default();
            hn.record(
                FeedSource::HackerNews,
                Some((200, br#"{"hits":[],"error":"qa-error"}"#)),
            );
            let result = assemble_live_items(
                &FeedPreferences::default(),
                github,
                FeedBatch::default(),
                hn,
            );
            assert_eq!(result.unwrap_err(), FeedFailure::AllFailed);
        }

        #[test]
        fn valid_empty_search_advances_the_check_even_when_other_requests_fail() {
            for cache in [None, Some(history())] {
                let warm = cache.is_some();
                let prefs = FeedPreferences::default();
                let mut github = FeedBatch::default();
                github.record(FeedSource::GitHub, Some((200, br#"{"items":[]}"#)));
                github.record(FeedSource::GitHub, None);
                let result =
                    assemble_live_items(&prefs, github, FeedBatch::default(), FeedBatch::default());
                let mut written = None;
                let (response, added) =
                    finish_feed_refresh(prefs, cache, false, result, |snapshot| {
                        written = Some(snapshot.clone());
                    });
                assert!(response.ok && !response.from_cache && !response.unavailable);
                assert!(response.error.is_none() && added.is_empty());
                assert_eq!(response.fresh_count, 0);
                assert!(parse_rfc3339_millis(&response.fetched_at) > 0);
                assert_ne!(response.fetched_at, OLD);
                let written = written.unwrap();
                assert_eq!(written.fetched_at, response.fetched_at);
                assert_eq!(written.items.len(), if warm { 1 } else { 0 });
                if warm {
                    assert_eq!(written.items[0].id, "qa-old");
                }
            }
        }

        #[test]
        fn partial_success_keeps_valid_rows_and_deduplicates_repeated_hits() {
            let prefs = FeedPreferences::default();
            let mut hn = FeedBatch::default();
            let hits = br#"{"hits":[{},{"objectID":"42","title":"QA story"}]}"#;
            hn.record(FeedSource::HackerNews, Some((200, hits)));
            hn.record(FeedSource::HackerNews, Some((200, hits)));
            let mut pypi = FeedBatch::default();
            pypi.record(
                FeedSource::PyPi,
                Some((200, br#"{"info":{"name":"qa","version":"1"}}"#)),
            );
            let result = assemble_live_items(&prefs, FeedBatch::default(), pypi, hn);
            let (response, added) =
                finish_feed_refresh(prefs, Some(history()), false, result, |_| {});
            assert!(response.ok && !response.from_cache);
            assert_eq!(response.total_cached_count, 3);
            assert_eq!(response.fresh_count, 2);
            assert_eq!(added.len(), 2);
            assert!(added.iter().any(|item| item.id == "hn_42"));
            assert!(added.iter().any(|item| item.id == "pypi_qa_1"));
        }
    }

    #[test]
    fn bot_command_views_exclude_private_fields_without_changing_storage() {
        let mut row: BotChannelBinding = serde_json::from_value(json!({
            "id": "fixture", "platform": "wecom", "botName": "Example",
            "appId": "example", "webhookUrl": "https://fixture.invalid/private",
            "secretSign": "fixture-sign", "verificationToken": "fixture-token",
            "callbackUrl": "http://127.0.0.1:7474/api/v1/channels/fixture/ingress"
        }))
        .unwrap();
        let view = &bot_binding_views(vec![row.clone()])[0];
        assert_eq!(view["callbackUrl"], row.callback_url);
        let stored = serde_json::to_value(&row).unwrap();
        for key in ["appId", "webhookUrl", "secretSign", "verificationToken"] {
            assert!(view.get(key).is_none());
            assert!(stored[key].is_string());
        }
        row.callback_url.push_str("?key=fixture");
        row.last_status = Some(format!("Request failed at {}", row.webhook_url));
        let view = bot_binding_views(vec![row.clone()]);
        assert!(view[0]["lastStatus"].is_null());
        row.last_status = Some("feed_dispatched".into());
        assert_eq!(
            bot_binding_views(vec![row.clone()])[0]["lastStatus"],
            "feed_dispatched"
        );
        assert_eq!(bot_binding_views(vec![row])[0]["callbackUrl"], "");
    }

    #[test]
    fn inherits_legacy_cache_and_merges_fresh_items_without_dropping_history() {
        let _guard = TEST_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let root = std::env::temp_dir().join(format!("dcc_feed_test_{}", Uuid::new_v4().simple()));
        let canonical = root.join("canonical");
        let legacy = root.join("legacy");
        fs::create_dir_all(&legacy).unwrap();

        let legacy_item = sample_item(
            "gh_legacy_1",
            "Blender OpenUSD Bridge",
            "DCC & 3D AI",
            "2026-12-07T07:00:00Z",
        );
        let legacy_cache = FeedCacheFile {
            fetched_at: "2026-12-07T07:04:46Z".to_string(),
            preferences: None,
            items: vec![legacy_item.clone()],
        };
        fs::write(
            legacy.join("feed-cache.json"),
            serde_json::to_string_pretty(&legacy_cache).unwrap(),
        )
        .unwrap();

        unsafe {
            std::env::set_var("DCC_BUDDY_DATA_DIR", &canonical);
            std::env::set_var("DCC_BUDDY_LEGACY_DIR", &legacy);
        }

        let (loaded, inherited) = load_feed_cache();
        assert!(inherited, "should inherit legacy feed-cache.json");
        let loaded = loaded.expect("cache should parse");
        assert_eq!(loaded.items.len(), 1);
        assert_eq!(loaded.items[0].id, "gh_legacy_1");

        // Now add a custom dynamic tag and merge fresh incoming items
        let updated_prefs = apply_feed_preferences_patch(&json!({
            "topicTags": [
                { "id": "Gaussian Splatting", "label": "3DGS 实时渲染", "keywords": ["gaussian", "splatting", "3dgs"], "enabled": true },
                { "id": "DCC & 3D AI", "label": "DCC & 3D AI", "keywords": ["blender", "usd"], "enabled": true }
            ],
            "likedIds": ["gh_legacy_1"]
        }))
        .unwrap();

        let fresh_item = sample_item(
            "gh_fresh_2",
            "Fast Gaussian Splatting Viewer",
            "Agent & LLM",
            "2026-12-09T08:00:00Z",
        );
        let (merged, newly_added) =
            merge_feed_items(loaded.items, vec![fresh_item], &updated_prefs);
        assert_eq!(newly_added.len(), 1);
        assert_eq!(
            merged.len(),
            2,
            "legacy item must be preserved alongside new item"
        );
        assert_eq!(merged[0].id, "gh_fresh_2");
        assert_eq!(
            merged[0].topic_tag, "Gaussian Splatting",
            "fresh item should classify into dynamic custom tag"
        );
        assert_eq!(merged[1].id, "gh_legacy_1");
        assert!(merged[1].liked, "liked flag must be preserved");

        let queries = derive_queries_from_preferences(&updated_prefs);
        assert!(
            queries
                .gh_queries
                .iter()
                .any(|q| q.to_lowercase().contains("gaussian")),
            "custom dynamic tag must generate live GitHub query"
        );

        unsafe {
            std::env::remove_var("DCC_BUDDY_DATA_DIR");
            std::env::remove_var("DCC_BUDDY_LEGACY_DIR");
        }
        let _ = fs::remove_dir_all(&root);
    }

    async fn verify_binding_edits_during_delivery(files: &ChannelFiles, items: &[FeedCuratedItem]) {
        use std::sync::atomic::{AtomicUsize, Ordering};

        let requests = Arc::new(AtomicUsize::new(0));
        let count = requests.clone();
        let pending = files.clone();
        let app = Router::new().route(
            "/pending",
            post(move || {
                let count = count.clone();
                let pending = pending.clone();
                async move {
                    if count.fetch_add(1, Ordering::SeqCst) == 0 {
                        // Change both destinations before the first HTTP response.
                        {
                            let _guard = lock_feed_state();
                            pending.delete_locked("next").unwrap();
                        }
                        pending
                            .save(&json!({"id":"first","enabled":false}))
                            .unwrap();
                        let mut prefs: Value =
                            serde_json::from_slice(&fs::read(&pending.preferences).unwrap())
                                .unwrap();
                        prefs["likedIds"] = json!(["saved"]);
                        fs::write(&pending.preferences, prefs.to_string()).unwrap();
                    }
                    Json(json!({"errcode":0}))
                }
            }),
        );
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let address = listener.local_addr().unwrap();
        let base = format!("http://{address}");
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        for id in ["first", "next"] {
            files.save(&json!({
                "id":id, "agentId":"voxy-lead", "platform":"wecom", "webhookUrl":format!("{base}/pending")
            }))
            .unwrap();
        }
        let prefs = channel_tests::subscribe(files, &["first", "next"]);
        let no_match = dispatch_digest(
            files,
            items,
            &prefs,
            None,
            Some("unrelated".into()),
            None,
            Some(&base),
        )
        .await;
        assert!(no_match.is_err());
        assert_eq!(requests.load(Ordering::SeqCst), 0);

        let report = dispatch_digest(files, items, &prefs, None, None, None, Some(&base))
            .await
            .unwrap();
        assert_eq!(requests.load(Ordering::SeqCst), 1);
        assert_eq!(report.results.len(), 2);
        assert!(report.results[0].delivered);
        assert!(!report.results[1].delivered);
        let rows = files.load().unwrap();
        assert!(!rows.iter().any(|row| row.id == "next"));
        let first = rows.iter().find(|row| row.id == "first").unwrap();
        assert!(!first.enabled && first.last_triggered_at.is_none());
        let current: FeedPreferences =
            serde_json::from_slice(&fs::read(&files.preferences).unwrap()).unwrap();
        assert_eq!(current.subscriptions.channel_ids, ["first"]);
        assert!(current.liked_ids.iter().any(|id| id == "saved"));
        server.abort();
    }

    #[tokio::test]
    async fn shared_im_dispatcher_delivers_feed_digest_to_wecom_wechat_feishu_and_dingtalk() {
        let dir = tempfile::tempdir().unwrap();
        let files = channel_tests::profile(dir.path());
        type CapturedWebhooks = Arc<Mutex<Vec<(String, HashMap<String, String>, Value)>>>;
        let received: CapturedWebhooks = Arc::new(Mutex::new(Vec::new()));

        async fn sink(
            axum::extract::Path(kind): axum::extract::Path<String>,
            uri: axum::http::Uri,
            State(store): State<CapturedWebhooks>,
            Json(body): Json<Value>,
        ) -> Json<Value> {
            let url = Url::parse(&format!("http://127.0.0.1{uri}")).unwrap();
            let qs = url.query_pairs().into_owned().collect();
            let receipt = if kind == "feishu" {
                json!({"code": 0})
            } else {
                json!({"errcode": 0})
            };
            store.lock().unwrap().push((kind, qs, body));
            Json(receipt)
        }

        let app = Router::new()
            .route("/hook/{kind}", post(sink))
            .with_state(Arc::clone(&received));
        let listener = TcpListener::bind(SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), 0))
            .await
            .unwrap();
        let port = listener.local_addr().unwrap().port();
        let base = format!("http://127.0.0.1:{port}");
        let server = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        for (id, platform, name, secret) in [
            ("ch_wecom", "wecom", "WeCom fixture", ""),
            ("ch_wechat", "wechat", "WeChat fixture", ""),
            ("ch_feishu", "feishu", "Feishu fixture", "fixture-sign"),
            ("ch_ding", "dingtalk", "DingTalk fixture", "fixture-sign"),
        ] {
            files
                .save(&json!({
                    "id": id,
                    "agentId": "voxy-lead",
                    "platform": platform,
                    "botName": name,
                    "webhookUrl": format!("{base}/hook/{platform}"),
                    "secretSign": secret,
                    "enabled": true,
                    "autoReply": true
                }))
                .unwrap();
        }

        let prefs =
            channel_tests::subscribe(&files, &["ch_wecom", "ch_wechat", "ch_feishu", "ch_ding"]);

        let items = [
            channel_tests::digest_item(),
            FeedCuratedItem {
                id: "second".into(),
                title: "DCC Buddy fixture".into(),
                ..channel_tests::digest_item()
            },
        ];

        let report = dispatch_digest(&files, &items, &prefs, None, None, Some(2), Some(&base))
            .await
            .unwrap();
        assert!(report.ok);
        assert_eq!(report.item_count, 2);
        assert_eq!(report.results.len(), 4);
        assert!(report.results.iter().all(|r| r.delivered));

        {
            let logs = received.lock().unwrap();
            assert_eq!(logs.len(), 4);
            // Verify platform-specific envelopes & signatures
            let wecom = logs.iter().find(|(k, _, _)| k == "wecom").unwrap();
            assert_eq!(
                wecom.2.get("msgtype").and_then(Value::as_str),
                Some("markdown")
            );
            let wechat = logs.iter().find(|(k, _, _)| k == "wechat").unwrap();
            assert!(wechat
                .2
                .get("text")
                .and_then(Value::as_str)
                .unwrap()
                .contains("DCC Buddy fixture"));
            let feishu = logs.iter().find(|(k, _, _)| k == "feishu").unwrap();
            assert_eq!(
                feishu.2.get("msg_type").and_then(Value::as_str),
                Some("interactive")
            );
            assert!(feishu.2.get("sign").and_then(Value::as_str).is_some());
            let ding = logs.iter().find(|(k, _, _)| k == "dingtalk").unwrap();
            assert!(ding.1.contains_key("sign") && ding.1.contains_key("timestamp"));
        }

        server.abort();
        verify_binding_edits_during_delivery(&files, &items).await;
    }

    #[test]
    fn discard_if_query_plan_changed_drops_stale_results() {
        let initial_prefs = FeedPreferences::default();
        let used = plan_feed_queries(&initial_prefs);
        let item = sample_item("gh_stale", "Stale", "MCP 生态", "2026-12-09T07:00:00Z");

        // Unchanged query plan keeps fetched results.
        let unchanged =
            discard_if_query_plan_changed(&used, &initial_prefs, Ok(vec![item.clone()]));
        assert_eq!(unchanged.unwrap().len(), 1);

        // Changed topic tags and prompt alter the query plan and discard fetched results.
        let mut changed_prefs = initial_prefs.clone();
        changed_prefs.prompt = "robotics".to_string();
        changed_prefs.topic_tags = vec![FeedTopicTag {
            id: "robotics".to_string(),
            label: "Robotics".to_string(),
            keywords: vec!["robotics".to_string()],
            enabled: true,
        }];
        assert_ne!(plan_feed_queries(&changed_prefs), used);
        let discarded =
            discard_if_query_plan_changed(&used, &changed_prefs, Ok(vec![item.clone()]));
        assert_eq!(discarded.unwrap_err(), FeedFailure::AllFailed);

        // Disabling all sources returns NoSources without keeping stale results.
        let mut disabled_prefs = initial_prefs;
        for tag in &mut disabled_prefs.topic_tags {
            tag.enabled = false;
        }
        let disabled = discard_if_query_plan_changed(&used, &disabled_prefs, Ok(vec![item]));
        assert_eq!(disabled.unwrap_err(), FeedFailure::NoSources);
    }
}
