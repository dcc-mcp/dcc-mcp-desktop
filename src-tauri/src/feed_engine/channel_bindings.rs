use super::{
    bot_bindings_path, feed_prefs_path, inherit_legacy_file_if_missing, lock_feed_state,
    normalize_platform, still_subscribed, upsert_bot_binding, validate_outbound_webhook_url,
    BotChannelBinding, FeedSubscriptionConfig,
};
use serde_json::Value;
use std::{fs, path::PathBuf};
use tauri::{Manager, Url, Webview};

impl std::fmt::Debug for BotChannelBinding {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("BotChannelBinding")
            .field("id", &self.id)
            .field("agent_id", &self.agent_id)
            .field("platform", &self.platform)
            .field("enabled", &self.enabled)
            .finish_non_exhaustive()
    }
}

// Only an explicit refresh from the local workbench may also push subscriptions.
// A cold-cache read for a manual send must never fan out to other destinations.
tokio::task_local! {
    static SUBSCRIPTION_PUSH: bool;
}

pub(super) fn allows_subscription_push() -> bool {
    SUBSCRIPTION_PUSH
        .try_with(|enabled| *enabled)
        .unwrap_or(false)
}

pub(super) async fn workbench_refresh(force: bool) -> Result<super::FeedResponse, String> {
    with_push_permission(force, super::get_or_refresh_feed(force)).await
}

pub(super) async fn with_push_permission<F: std::future::Future>(
    explicit: bool,
    refresh: F,
) -> F::Output {
    SUBSCRIPTION_PUSH.scope(explicit, refresh).await
}

pub(super) fn local_workbench(label: &str, window: &str, url: &Url, dev: Option<&Url>) -> bool {
    if label != "main" || window != "main" || !url.username().is_empty() || url.password().is_some()
    {
        return false;
    }
    match (url.scheme(), url.host_str(), url.port()) {
        ("tauri", Some("localhost"), None) | ("http" | "https", Some("tauri.localhost"), None) => {
            true
        }
        ("http" | "https", Some("127.0.0.1" | "localhost" | "[::1]"), _) => {
            dev.is_some_and(|configured| configured.origin() == url.origin())
        }
        _ => false,
    }
}

pub(super) fn require_local_workbench(webview: &Webview) -> Result<(), String> {
    let dev = if tauri::is_dev() {
        webview.app_handle().config().build.dev_url.as_ref()
    } else {
        None
    };
    if webview
        .url()
        .is_ok_and(|url| local_workbench(webview.label(), webview.window().label(), &url, dev))
    {
        Ok(())
    } else {
        Err("IM channels require the local DCC Buddy workbench".into())
    }
}

/// A dispatch retains the same two files across every await. Legacy inheritance
/// belongs to local profile selection, never to reading an arbitrary path.
#[derive(Clone)]
pub(super) struct ChannelFiles {
    pub(super) bindings: PathBuf,
    pub(super) preferences: PathBuf,
}

impl ChannelFiles {
    pub(super) fn local() -> Self {
        let _guard = lock_feed_state();
        let bindings = bot_bindings_path();
        inherit_legacy_file_if_missing(&bindings, "bot-bindings.json");
        Self {
            bindings,
            preferences: feed_prefs_path(),
        }
    }

    pub(super) fn load(&self) -> Result<Vec<BotChannelBinding>, String> {
        let _guard = lock_feed_state();
        self.read_locked()
    }

    pub(super) fn read_locked(&self) -> Result<Vec<BotChannelBinding>, String> {
        match fs::read(&self.bindings) {
            Ok(raw) => serde_json::from_slice(&raw).map_err(|_| "Invalid bot bindings".into()),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
            Err(_) => Err("Failed reading bot bindings".into()),
        }
    }

    fn write_locked(&self, rows: &[BotChannelBinding]) -> Result<(), String> {
        let body =
            serde_json::to_vec_pretty(rows).map_err(|_| "Failed serializing bot bindings")?;
        fs::write(&self.bindings, body).map_err(|_| "Failed writing bot bindings".into())
    }

    pub(super) fn save(&self, payload: &Value) -> Result<Vec<BotChannelBinding>, String> {
        let _guard = lock_feed_state();
        let mut rows = self.read_locked()?;
        validate_edit(&rows, payload)?;
        upsert_bot_binding(&mut rows, payload);
        self.write_locked(&rows)?;
        Ok(rows)
    }

    pub(super) fn delete_locked(&self, id: &str) -> Result<Vec<BotChannelBinding>, String> {
        let mut rows = self.read_locked()?;
        if rows.iter().filter(|row| row.id == id).count() > 1 {
            return Err("Ambiguous channel binding".into());
        }
        // Prune only this ID, preserving unrelated settings and unknown fields.
        let mut prefs: Value = match fs::read(&self.preferences) {
            Ok(bytes) => serde_json::from_slice(&bytes).map_err(|_| "Invalid feed preferences")?,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Value::Null,
            Err(_) => return Err("Failed reading feed preferences".into()),
        };
        rows.retain(|row| row.id != id);
        self.write_locked(&rows)?;
        if let Some(ids) = prefs
            .pointer_mut("/subscriptions/channelIds")
            .and_then(Value::as_array_mut)
        {
            let before = ids.len();
            ids.retain(|entry| entry != id);
            if ids.len() != before {
                let bytes =
                    serde_json::to_vec_pretty(&prefs).map_err(|_| "Invalid feed preferences")?;
                fs::write(&self.preferences, bytes)
                    .map_err(|_| "Failed writing feed preferences")?;
            }
        }
        Ok(rows)
    }

    pub(super) fn still_subscribed_locked(
        &self,
        id: &str,
        planned: &FeedSubscriptionConfig,
    ) -> bool {
        fs::read(&self.preferences)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
            .and_then(|mut prefs| {
                serde_json::from_value(prefs.get_mut("subscriptions")?.take()).ok()
            })
            .is_some_and(|current| still_subscribed(id, planned, &current))
    }
}

fn validate_edit(rows: &[BotChannelBinding], patch: &Value) -> Result<(), String> {
    if !patch.is_object()
        || ["enabled", "autoReply"]
            .iter()
            .any(|key| patch.get(*key).is_some_and(|v| !v.is_boolean()))
        || patch
            .get("cuemeshChannelId")
            .is_some_and(|v| !v.is_null() && !v.is_string())
        || ["appId", "webhookUrl", "secretSign", "verificationToken"]
            .iter()
            .any(|key| patch.get(*key).is_some_and(|v| !v.is_string()))
        || ["id", "agentId", "platform"].iter().any(|key| {
            patch.get(*key).is_some_and(|v| {
                v.as_str()
                    .is_none_or(|s| s.trim().is_empty() || s.chars().any(char::is_control))
            })
        })
    {
        return Err("Invalid bot binding".into());
    }
    if let Some(url) = patch["webhookUrl"]
        .as_str()
        .filter(|s| !s.trim().is_empty())
    {
        validate_outbound_webhook_url(url)?;
    }
    let id = patch["id"].as_str().map(str::trim);
    let platform = patch["platform"].as_str().map(normalize_platform);
    if platform.as_deref() == Some("unknown") {
        return Err("Unsupported bot platform".into());
    }
    let mut matches = rows.iter().filter(|row| Some(row.id.as_str()) == id);
    if let Some(row) = matches.next() {
        if matches.next().is_some() {
            return Err("Ambiguous channel binding".into());
        }
        // Omitted private fields are retained only within the original grant.
        if patch["agentId"]
            .as_str()
            .is_some_and(|s| s.trim() != row.agent_id)
            || platform.is_some_and(|p| p != normalize_platform(&row.platform))
        {
            return Err("Create a separate binding for another owner or platform".into());
        }
    } else if platform.is_none() || patch.get("agentId").is_none() {
        return Err("A new binding requires an owner and platform".into());
    }
    Ok(())
}
