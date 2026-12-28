//! One non-replayable POST per selected binding. Never return remote text or a URL.

use super::{
    build_platform_outbound_payload, normalize_platform, BotChannelBinding, ChannelDispatchResult,
    FEED_USER_AGENT,
};
use reqwest::{redirect, retry, Client, Response};
use serde_json::{json, Value};
use std::time::Duration;
use tauri::Url;

const MAX_RECEIPT_BYTES: usize = 64 * 1024;
const INVALID_RECEIPT: &str = "Invalid channel receipt";
const REFUSED: &str = "Channel refused delivery";

fn check_outcome(body: &Value) -> Result<(), String> {
    if !body.is_object() {
        return Err(INVALID_RECEIPT.into());
    }
    // A success flag cannot override a conflicting business error. Only numeric
    // codes are safe to include in diagnostics, never a server-supplied message.
    for field in ["errcode", "code", "StatusCode", "ret"] {
        if let Some(code) = body.get(field) {
            match code.as_i64() {
                Some(0) => {}
                Some(n) => return Err(format!("{REFUSED} ({field} {n})")),
                None => return Err(INVALID_RECEIPT.into()),
            }
        }
    }
    let status_ok = match body.get("status") {
        None => true,
        Some(Value::String(status)) => matches!(
            status.trim().to_ascii_lowercase().as_str(),
            "ok" | "success" | "sent" | "delivered" | "accepted"
        ),
        Some(status) => matches!(status.as_u64(), Some(0 | 200..=299)),
    };
    if !status_ok
        || ["ok", "success", "delivered", "accepted", "sent"]
            .iter()
            .any(|key| body.get(*key).is_some_and(|flag| flag != true))
        || body
            .get("error")
            .is_some_and(|error| !error.is_null() && error != false)
    {
        return Err(REFUSED.into());
    }
    Ok(())
}

fn webhook_receipt(platform: &str, body: &Value) -> Result<(), String> {
    check_outcome(body)?;
    let accepted = match platform {
        "wecom" | "dingtalk" => body["errcode"] == 0,
        "feishu" => body["code"] == 0 || body["StatusCode"] == 0,
        "wechat" | "webhook" => true,
        _ => false,
    };
    if accepted {
        Ok(())
    } else {
        Err(INVALID_RECEIPT.into())
    }
}

async fn check_receipt(
    mut response: Response,
    platform: &str,
    channel: Option<&str>,
) -> Result<(), String> {
    if !response.status().is_success() {
        return Err(format!("HTTP {}", response.status().as_u16()));
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "Incomplete channel receipt")?
    {
        if chunk.len() > MAX_RECEIPT_BYTES - bytes.len() {
            return Err("Channel receipt too large".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    // Generic hooks can acknowledge a POST with just a 2xx or plain "ok".
    if channel.is_none() && matches!(platform, "webhook" | "wechat") {
        let text = bytes.trim_ascii();
        if text.is_empty()
            || text.eq_ignore_ascii_case(b"ok")
            || text.eq_ignore_ascii_case(b"success")
        {
            return Ok(());
        }
    }
    let body: Value = serde_json::from_slice(&bytes).map_err(|_| INVALID_RECEIPT)?;
    let Some(channel) = channel else {
        return webhook_receipt(platform, &body);
    };
    check_outcome(&body)?;
    if body["channel_id"] != channel || body["status"] != "sent" {
        return Err(INVALID_RECEIPT.into());
    }
    // CueMesh wraps the endpoint's JSON even if the endpoint rejected the POST.
    match body.get("response") {
        Some(inner) => webhook_receipt(platform, inner),
        None if platform == "wecom" && body["transport"] == "wecom-websocket" => Ok(()),
        None => Err(INVALID_RECEIPT.into()),
    }
}

fn channel_url(base: Option<&str>, id: &str) -> Result<Url, String> {
    let mut url = Url::parse(base.unwrap_or("http://127.0.0.1:7474").trim())
        .map_err(|_| "Invalid local CueMesh address")?;
    if !matches!(url.scheme(), "http" | "https")
        || !matches!(url.host_str(), Some("127.0.0.1" | "[::1]" | "localhost"))
        || !url.username().is_empty()
        || url.password().is_some()
        || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
        || matches!(id, "" | "." | "..")
        || id.chars().any(char::is_control)
    {
        return Err("Invalid local CueMesh destination".into());
    }
    url.path_segments_mut()
        .map_err(|_| "Invalid local CueMesh address")?
        .extend(["api", "v1", "channels", id, "messages"]);
    Ok(url)
}

/// Shared by feed subscriptions and explicit bot notifications.
pub async fn deliver_message_to_binding(
    binding: &BotChannelBinding,
    title: &str,
    markdown_body: &str,
    cuemesh_base_url: Option<&str>,
) -> ChannelDispatchResult {
    let mut result = ChannelDispatchResult {
        binding_id: binding.id.clone(),
        bot_name: binding.bot_name.clone(),
        platform: normalize_platform(&binding.platform),
        delivered: false,
        http_status: None,
        transport: "disabled".into(),
        error: None,
    };
    result.error = send_once(binding, title, markdown_body, cuemesh_base_url, &mut result)
        .await
        .err();
    result.delivered = result.error.is_none();
    result
}

async fn send_once(
    binding: &BotChannelBinding,
    title: &str,
    markdown_body: &str,
    cuemesh_base_url: Option<&str>,
    result: &mut ChannelDispatchResult,
) -> Result<(), String> {
    if !binding.enabled {
        return Err("Channel binding disabled".into());
    }
    let platform = result.platform.as_str();
    if platform == "unknown" || binding.agent_id.trim().is_empty() || binding.id.trim().is_empty() {
        result.transport = "invalid".into();
        return Err("Invalid channel binding".into());
    }
    if markdown_body.trim().is_empty() {
        result.transport = "invalid".into();
        return Err("Channel message is empty".into());
    }
    let (url, payload, channel) = if !binding.webhook_url.trim().is_empty() {
        result.transport = "webhook-invalid".into();
        let (url, payload) = build_platform_outbound_payload(binding, title, markdown_body)?;
        result.transport = format!("{platform}-webhook");
        (url, payload, None)
    } else {
        result.transport = "cuemesh-channel".into();
        let session_id = binding
            .session_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        if platform == "wecom" && session_id.is_none() {
            return Err("WeCom requires an active inbound session_id or a webhook URL".into());
        }
        let id = binding
            .cuemesh_channel_id
            .as_deref()
            .map(str::trim)
            .filter(|id| !id.is_empty())
            .ok_or("No webhook URL or CueMesh channel configured")?;
        let url = channel_url(cuemesh_base_url, id)?;
        let payload =
            json!({"text": format!("{title}\n\n{markdown_body}"), "session_id": session_id});
        (url.to_string(), payload, Some(id))
    };
    let client = Client::builder()
        .no_proxy()
        .redirect(redirect::Policy::none())
        .retry(retry::never())
        .timeout(Duration::from_secs(8))
        .user_agent(FEED_USER_AGENT)
        .build()
        .map_err(|_| "Could not initialize channel transport")?;
    let response = client
        .post(url)
        .json(&payload)
        .send()
        .await
        .map_err(|error| {
            if error.is_timeout() {
                "Channel request timed out"
            } else {
                "Channel request failed"
            }
        })?;
    result.http_status = Some(response.status().as_u16());
    check_receipt(response, platform, channel).await
}
