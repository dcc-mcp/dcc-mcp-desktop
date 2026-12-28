//! Synthetic native IM tests. No environment overrides, discovery, or live profiles.

use super::*;
use axum::{
    body::Bytes,
    extract::State,
    http::{HeaderMap, Method, StatusCode, Uri},
    response::{IntoResponse, Response},
    Router,
};
use std::{
    net::Ipv4Addr,
    sync::{Arc, Mutex},
};
use tokio::net::TcpListener;

const OWNERS: [&str; 2] = ["voxy-lead", "voxy.team.model"];
const PLATFORMS: [&str; 4] = ["wecom", "feishu", "dingtalk", "webhook"];

struct Post {
    uri: Uri,
    body: Value,
}

#[derive(Default)]
struct Exchange {
    reply: Option<(u16, String)>,
    posts: Vec<Post>,
}

async fn receive(
    State(state): State<Arc<Mutex<Exchange>>>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
    bytes: Bytes,
) -> Response {
    let mut state = state.lock().unwrap();
    state.posts.push(Post {
        uri,
        body: serde_json::from_slice(&bytes).unwrap_or_default(),
    });
    if method != Method::POST
        || headers.contains_key("authorization")
        || headers.contains_key("cookie")
        || headers
            .get("content-type")
            .is_none_or(|value| value != "application/json")
    {
        return StatusCode::BAD_REQUEST.into_response();
    }
    let Some((status, text)) = state.reply.take() else {
        return StatusCode::CONFLICT.into_response();
    };
    let mut response = (StatusCode::from_u16(status).unwrap(), text).into_response();
    if response.status().is_redirection() {
        response
            .headers_mut()
            .insert("location", "/redirect-trap".parse().unwrap());
    }
    response
}

struct Peer {
    base: String,
    state: Arc<Mutex<Exchange>>,
    server: tokio::task::JoinHandle<()>,
}

impl Peer {
    async fn start() -> Self {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let state = Arc::new(Mutex::new(Exchange::default()));
        let router = Router::new().fallback(receive).with_state(state.clone());
        let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        Self {
            base,
            state,
            server,
        }
    }

    fn expect(&self, status: u16, body: impl ToString) {
        let mut state = self.state.lock().unwrap();
        assert!(state.posts.is_empty() && state.reply.is_none());
        state.reply = Some((status, body.to_string()));
    }

    fn one_post(&self) -> Post {
        let mut state = self.state.lock().unwrap();
        assert_eq!(
            state.posts.len(),
            1,
            "unexpected retry, redirect or fallback"
        );
        assert!(state.reply.is_none(), "unexpected method or headers");
        state.posts.pop().unwrap()
    }

    fn assert_idle(&self) {
        let state = self.state.lock().unwrap();
        assert!(state.posts.is_empty() && state.reply.is_none());
    }
}

impl Drop for Peer {
    fn drop(&mut self) {
        self.server.abort();
    }
}

pub(super) fn profile(root: &Path) -> ChannelFiles {
    ChannelFiles {
        bindings: root.join("bot-bindings.json"),
        preferences: root.join("feed-preferences.json"),
    }
}

pub(super) fn subscribe(files: &ChannelFiles, ids: &[&str]) -> FeedPreferences {
    let prefs = FeedPreferences {
        subscriptions: FeedSubscriptionConfig {
            enabled: true,
            channel_ids: ids.iter().map(|id| id.to_string()).collect(),
            auto_push_on_refresh: true,
            max_items_per_push: 3,
            ..Default::default()
        },
        ..Default::default()
    };
    fs::write(&files.preferences, serde_json::to_vec(&prefs).unwrap()).unwrap();
    prefs
}

pub(super) fn digest_item() -> FeedCuratedItem {
    serde_json::from_value(json!({
        "id": "fixture", "sourceKind": "fixture", "topicTag": "studio",
        "title": "Synthetic update", "summaryBeforeLink": "", "linkText": "details",
        "linkUrl": "#details", "summaryAfterLink": "", "publishedAt": "2026-12-27T00:00:00Z",
        "actionKind": "discuss", "actionLabel": "Discuss", "chatPrompt": "Review"
    }))
    .unwrap()
}

fn assert_public(value: &impl Serialize) {
    let text = serde_json::to_string(value).unwrap();
    for private in [
        "fixture-private",
        "webhookUrl",
        "secretSign",
        "appId",
        "verificationToken",
        "replyRevision",
    ] {
        assert!(!text.contains(private), "private field in public response");
    }
}

fn check_post(post: Post, platform: &str, id: &str, title: &str, markdown: &str) {
    assert_eq!(post.uri.path(), format!("/hook/{id}"));
    let url = Url::parse(&format!("http://127.0.0.1{}", post.uri)).unwrap();
    let query: BTreeMap<_, _> = url.query_pairs().into_owned().collect();
    assert!(query["key"] == format!("fixture-private-{id}"));
    assert_eq!(query.len(), if platform == "dingtalk" { 3 } else { 1 });
    let body = post.body;
    assert_public(&body);
    let secret = format!("fixture-private-sign-{id}");
    match platform {
        "wecom" => assert_eq!(
            body,
            json!({
                "msgtype": "markdown", "markdown": {"content": format!("### {title}\n{markdown}")}
            })
        ),
        "feishu" => {
            let timestamp = body["timestamp"].as_str().unwrap();
            assert!(timestamp.parse::<u64>().unwrap() > 0);
            let signature =
                compute_hmac_sha256_b64(format!("{timestamp}\n{secret}").as_bytes(), b"").unwrap();
            assert!(body["sign"] == signature);
            assert_eq!(body["msg_type"], "interactive");
            assert_eq!(body["card"]["header"]["title"]["content"], title);
            assert_eq!(body["card"]["elements"][0]["content"], markdown);
        }
        "dingtalk" => {
            let timestamp = &query["timestamp"];
            assert!(timestamp.parse::<u64>().unwrap() > 0);
            let signature = compute_hmac_sha256_b64(
                secret.as_bytes(),
                format!("{timestamp}\n{secret}").as_bytes(),
            )
            .unwrap();
            assert!(query["sign"] == signature);
            assert_eq!(
                body,
                json!({
                    "msgtype": "markdown", "markdown": {"title": title, "text": format!("### {title}\n\n{markdown}")}
                })
            );
        }
        "webhook" => assert_eq!(
            body,
            json!({
                "channel_id": id, "platform": "webhook", "title": title,
                "text": format!("{title}\n\n{markdown}"), "markdown": markdown
            })
        ),
        _ => unreachable!(),
    }
}

#[tokio::test]
async fn only_explicit_refresh_can_push_and_never_grants_a_parallel_cache_fill() {
    use super::channel_bindings::{allows_subscription_push, with_push_permission};
    assert!(!allows_subscription_push());
    let explicit = with_push_permission(true, async {
        assert!(allows_subscription_push());
        with_push_permission(false, async {
            assert!(!allows_subscription_push());
        })
        .await;
        tokio::task::yield_now().await;
        assert!(allows_subscription_push());
    });
    let cache_fill = async {
        assert!(!allows_subscription_push());
        with_push_permission(false, async {
            assert!(!allows_subscription_push());
        })
        .await;
    };
    tokio::join!(explicit, cache_fill);
    assert!(!allows_subscription_push());
}

#[tokio::test]
async fn main_and_specialist_bindings_round_trip_and_dispatch_once_per_explicit_target() {
    let dir = tempfile::tempdir().unwrap();
    let files = profile(dir.path());
    let peer = Peer::start().await;
    let mut prefs = FeedPreferences::default();
    let items = [digest_item()];
    let (title, markdown) = format_feed_digest_markdown(&items, 1);

    // Deliberately collide on display name and platform. Only the persisted ID
    // identifies the owner's destination, even after a public-only edit.
    for owner in OWNERS {
        for platform in PLATFORMS {
            let id = format!("{owner}-{platform}");
            let saved = files
                .save(&json!({
                    "id": id, "agentId": owner, "botName": "Shared name", "platform": platform,
                    "webhookUrl": format!("{}/hook/{id}?key=fixture-private-{id}", peer.base),
                    "secretSign": format!("fixture-private-sign-{id}"),
                    "appId": "fixture-private-app", "verificationToken": "fixture-private-token",
                    "cuemeshChannelId": "fallback-trap", "autoReply": false
                }))
                .unwrap();
            let view = bot_binding_views(saved);
            assert_public(&view);
            assert_eq!(view.last().unwrap()["agentId"], owner);
            assert_public(&bot_binding_views(
                files.save(&json!({"id": id, "enabled": true})).unwrap(),
            ));
            prefs.subscriptions.channel_ids.push(id);
        }
    }
    prefs.subscriptions.enabled = true;
    fs::write(&files.preferences, serde_json::to_vec(&prefs).unwrap()).unwrap();
    let reopened = profile(dir.path());
    let rows = reopened.load().unwrap();
    assert_eq!(rows.len(), 8);
    assert_public(&bot_binding_views(rows.clone()));
    for (selection, limit) in [(Some(vec![]), None), (None, Some(0))] {
        assert!(dispatch_digest(
            &reopened,
            &items,
            &prefs,
            selection,
            None,
            limit,
            Some(&peer.base)
        )
        .await
        .is_err());
    }
    peer.assert_idle();

    for row in rows {
        let id = &row.id;
        assert_eq!(id, &format!("{}-{}", row.agent_id, row.platform));
        assert!(row.enabled && !row.auto_reply);
        assert_public(&format!("{row:?}"));
        assert!(
            row.app_id == "fixture-private-app"
                && row.verification_token == "fixture-private-token"
        );
        assert!(row.last_triggered_at.is_none());
        let (accepted, rejected) = match row.platform.as_str() {
            "wecom" | "dingtalk" => (json!({"errcode": 0}), json!({"errcode": 41001})),
            "feishu" => (json!({"code": 0}), json!({"code": 41001})),
            "webhook" => (json!({"ok": true}), json!({"ok": true, "code": 41001})),
            _ => unreachable!(),
        };
        let refusal = if rejected.get("errcode").is_some() {
            "Channel refused delivery (errcode 41001)"
        } else {
            "Channel refused delivery (code 41001)"
        };
        for (status, mut body, error) in [
            (200, accepted.clone(), None),
            (200, rejected, Some(refusal)),
            (
                200,
                json!({"ok": false, "errcode": 0, "code": 0}),
                Some("Channel refused delivery"),
            ),
            (403, accepted.clone(), Some("HTTP 403")),
            (503, accepted.clone(), Some("HTTP 503")),
            (307, accepted, Some("HTTP 307")),
        ] {
            let delivered = error.is_none();
            body["message"] = json!("fixture-private-response");
            peer.expect(status, body);
            let report = dispatch_digest(
                &reopened,
                &items,
                &prefs,
                Some(vec![id.clone(), id.clone()]),
                None,
                Some(1),
                Some(&peer.base),
            )
            .await
            .unwrap();
            check_post(peer.one_post(), &row.platform, id, &title, &markdown);
            assert_public(&report);
            assert_eq!(report.ok, delivered);
            assert_eq!(report.item_count, 1);
            assert_eq!(report.results.len(), 1);
            let result = &report.results[0];
            assert_eq!(result.binding_id, *id);
            assert_eq!(result.platform, row.platform);
            assert_eq!(result.transport, format!("{}-webhook", row.platform));
            assert_eq!(result.http_status, Some(status));
            assert_eq!(result.delivered, delivered);
            assert_eq!(result.error.as_deref(), error);
            let views = bot_binding_views(reopened.load().unwrap());
            assert_public(&views);
            let saved = views.iter().find(|v| v["id"] == *id).unwrap();
            assert_eq!(saved["agentId"], row.agent_id);
            assert_eq!(
                saved["lastStatus"],
                if delivered {
                    "feed_dispatched"
                } else {
                    "dispatch_failed"
                }
            );
            assert!(saved["lastTriggeredAt"].is_string());
        }
    }
    peer.assert_idle();
}

fn direct_binding(base: &str, platform: &str) -> BotChannelBinding {
    serde_json::from_value(json!({
        "id": "outbound", "agentId": OWNERS[1], "botName": "Fixture", "platform": platform,
        "webhookUrl": format!("{base}/fixture-private-hook?key=fixture-private-key"),
        "cuemeshChannelId": "local-channel", "sessionId": "fixture-session"
    }))
    .unwrap()
}

#[tokio::test]
async fn persisted_disabled_missing_and_ambiguous_grants_cannot_send_or_record_success() {
    let dir = tempfile::tempdir().unwrap();
    let files = profile(dir.path());
    let peer = Peer::start().await;
    let mut specialist = direct_binding(&peer.base, "wecom");
    let mut lead = specialist.clone();
    lead.agent_id = OWNERS[0].into();
    specialist.id = "disabled".into();
    specialist.enabled = false;
    let mut conflicting = lead.clone();
    conflicting.agent_id = OWNERS[1].into();
    let rows = serde_json::to_vec(&[lead, conflicting, specialist]).unwrap();
    fs::write(&files.bindings, &rows).unwrap();
    let prefs = subscribe(&files, &["disabled", "missing", "outbound"]);
    let report = dispatch_digest(
        &files,
        &[digest_item()],
        &prefs,
        None,
        None,
        None,
        Some(&peer.base),
    )
    .await
    .unwrap();
    assert!(!report.ok);
    assert_public(&report);
    assert_eq!(report.results.len(), 3);
    for (result, reason) in report
        .results
        .iter()
        .zip(["disabled", "missing", "ambiguous"])
    {
        assert!(!result.delivered && result.http_status.is_none() && result.error.is_some());
        assert_eq!(result.transport, reason);
    }
    assert!(fs::read(&files.bindings).unwrap() == rows);
    peer.assert_idle();
}

#[tokio::test]
async fn provider_receipts_require_unambiguous_acceptance_and_never_echo_remote_text() {
    let peer = Peer::start().await;
    for (platform, body, accepted) in [
        ("feishu", r#"{"StatusCode":0}"#, true),
        ("feishu", r#"{"StatusCode":19021,"code":0}"#, false),
        ("feishu", r#"{"errcode":0}"#, false),
        ("wecom", r#"{"errcode":0,"success":false}"#, false),
        ("wecom", r#"{"errcode":"0"}"#, false),
        ("dingtalk", r#"{"errcode":0,"code":-1}"#, false),
        ("dingtalk", r#"{"ok":true}"#, false),
        ("webhook", r#"{"delivered":false}"#, false),
        ("webhook", r#"{"error":"fixture-private-response"}"#, false),
        ("webhook", r#"{"status":"rejected"}"#, false),
        ("webhook", r#"{"status":503,"ok":true}"#, false),
        ("webhook", r#"{"status":false}"#, false),
        ("webhook", r#"{"code":"fixture-private-code"}"#, false),
        ("webhook", "ok", true),
        ("wecom", "", false),
        ("feishu", "<html>fixture-private-response</html>", false),
        ("dingtalk", "{", false),
        ("webhook", "fixture-private-response", false),
    ] {
        peer.expect(200, body);
        let binding = direct_binding(&peer.base, platform);
        let result =
            deliver_message_to_binding(&binding, "Title", "Message", Some(&peer.base)).await;
        assert_public(&result);
        assert_eq!(result.http_status, Some(200));
        assert_eq!(result.delivered, accepted, "{platform}");
        assert_eq!(result.error.is_none(), accepted);
        assert_eq!(peer.one_post().uri.path(), "/fixture-private-hook");
    }
    let binding = direct_binding(&peer.base, "webhook");
    peer.expect(204, "");
    let result = deliver_message_to_binding(&binding, "Title", "Message", Some(&peer.base)).await;
    assert!(result.delivered);
    assert_eq!(result.http_status, Some(204));
    peer.one_post();
    peer.expect(200, json!({"ok":true,"data":"x".repeat(65536)}));
    let result = deliver_message_to_binding(&binding, "Title", "Message", Some(&peer.base)).await;
    assert!(!result.delivered);
    assert_eq!(result.error.as_deref(), Some("Channel receipt too large"));
    peer.one_post();
}

#[tokio::test]
async fn cuemesh_requires_a_matching_receipt_and_honors_nested_platform_refusals() {
    let peer = Peer::start().await;
    let mut binding = direct_binding(&peer.base, "wecom");
    binding.webhook_url.clear();
    for (body, delivered) in [
        (
            json!({"channel_id":"local-channel","status":"sent","transport":"wecom-websocket"}),
            true,
        ),
        (
            json!({"channel_id":"local-channel","status":"sent","response":{"errcode":0}}),
            true,
        ),
        (
            json!({"channel_id":"local-channel","status":"sent","response":{"errcode":40014,"errmsg":"fixture-private"}}),
            false,
        ),
        (
            json!({"channel_id":"wrong","status":"sent","response":{"errcode":0}}),
            false,
        ),
        (
            json!({"channel_id":"local-channel","status":"failed"}),
            false,
        ),
        (
            json!({"channel_id":"local-channel","status":"sent","ok":false,"response":{"errcode":0}}),
            false,
        ),
    ] {
        peer.expect(200, body);
        let result =
            deliver_message_to_binding(&binding, "Title", "Message", Some(&peer.base)).await;
        let post = peer.one_post();
        assert_eq!(post.uri.path(), "/api/v1/channels/local-channel/messages");
        assert_eq!(
            post.body,
            json!({"text":"Title\n\nMessage","session_id":"fixture-session"})
        );
        assert_eq!(result.transport, "cuemesh-channel");
        assert_eq!(result.http_status, Some(200));
        assert_eq!(result.delivered, delivered);
        assert_public(&result);
    }
    binding.session_id = None;
    assert!(
        !deliver_message_to_binding(&binding, "Title", "Message", Some(&peer.base))
            .await
            .delivered
    );
    peer.assert_idle();
}

#[tokio::test]
async fn invalid_disabled_and_unconfigured_destinations_make_no_request() {
    let peer = Peer::start().await;
    let binding = direct_binding(&peer.base, "webhook");
    let mut disabled = binding.clone();
    disabled.enabled = false;
    let mut invalid = binding.clone();
    invalid.webhook_url = "invalid-fixture-private-url".into();
    let mut missing = binding.clone();
    missing.webhook_url.clear();
    missing.cuemesh_channel_id = None;
    let mut unsupported = binding.clone();
    unsupported.platform = "unsupported".into();
    let mut user_info = binding.clone();
    user_info.webhook_url = peer.base.replace("://", "://fixture-private@");
    let mut unavailable_key = direct_binding(&peer.base, "feishu");
    unavailable_key.secret_sign = "sealed".into();
    for row in [
        disabled,
        invalid,
        missing,
        unsupported,
        user_info,
        unavailable_key,
    ] {
        let result = deliver_message_to_binding(&row, "Title", "Message", Some(&peer.base)).await;
        assert!(!result.delivered && result.error.is_some() && result.http_status.is_none());
        assert_public(&result);
    }
    let empty = deliver_message_to_binding(&binding, "Title", " ", Some(&peer.base)).await;
    assert!(!empty.delivered && empty.http_status.is_none());
    peer.assert_idle();
}

#[tokio::test]
async fn a_dropped_connection_has_no_http_status_and_cannot_fall_back_to_cuemesh() {
    let peer = Peer::start().await;
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let binding = direct_binding(&base, "dingtalk");
    let close = async {
        let (socket, _) = tokio::time::timeout(Duration::from_secs(5), listener.accept())
            .await
            .unwrap()
            .unwrap();
        drop(socket);
    };
    let (result, ()) = tokio::join!(
        deliver_message_to_binding(&binding, "Title", "Message", Some(&peer.base)),
        close
    );
    assert!(!result.delivered && result.error.is_some());
    assert_eq!(result.http_status, None);
    assert_eq!(result.transport, "dingtalk-webhook");
    assert_public(&result);
    peer.assert_idle();
}

#[test]
fn invalid_edits_cannot_reassign_another_owners_credentials_or_destroy_a_profile() {
    let dir = tempfile::tempdir().unwrap();
    let files = profile(dir.path());
    let initial = json!({
        "id": "shared", "agentId": OWNERS[1], "platform": "ding",
        "secretSign": "fixture-private-sign", "verificationToken": "fixture-private-token"
    });
    files.save(&initial).unwrap();
    let original = fs::read(&files.bindings).unwrap();
    for patch in [
        json!({"id":"shared","agentId":OWNERS[0]}),
        json!({"id":"shared","platform":"feishu"}),
        json!({"id":"shared","webhookUrl":false}),
        json!({"id":"shared","webhookUrl":"fixture-private-invalid"}),
        json!({"id":"shared","secretSign":null}),
        json!({"id":"shared","agentId":" "}),
        json!({"platform":"typo"}),
        json!({"platform":"wecom"}),
        json!({"agentId":OWNERS[1]}),
        json!({"id":"shared","enabled":"false"}),
        json!({"id":"shared","cuemeshChannelId":true}),
    ] {
        assert_public(&files.save(&patch).unwrap_err());
        assert!(fs::read(&files.bindings).unwrap() == original);
    }
    let rows = files.save(&json!({"id":"shared","secretSign":""})).unwrap();
    assert!(
        rows[0].secret_sign.is_empty() && rows[0].verification_token == "fixture-private-token"
    );
    let duplicates = serde_json::to_vec(&[&rows[0], &rows[0]]).unwrap();
    for contents in [duplicates, b"fixture-private-corrupt".to_vec()] {
        fs::write(&files.bindings, &contents).unwrap();
        assert_public(&files.save(&initial).unwrap_err());
        assert!(fs::read(&files.bindings).unwrap() == contents);
    }
}

#[tokio::test]
async fn changing_or_clearing_the_connector_revokes_the_previous_reply_context() {
    let dir = tempfile::tempdir().unwrap();
    let files = profile(dir.path());
    let peer = Peer::start().await;
    let original = files
        .save(&json!({
            "agentId": OWNERS[1], "platform":"wecom", "cuemeshChannelId":"original",
            "sessionId":"original-session"
        }))
        .unwrap();
    let id = &original[0].id;
    let edited = files
        .save(&json!({"id":id, "cuemeshChannelId":"replacement"}))
        .unwrap();
    assert!(edited[0].session_id.is_none());
    let result = deliver_message_to_binding(&edited[0], "Title", "Message", Some(&peer.base)).await;
    assert!(!result.delivered && result.http_status.is_none());
    files
        .save(&json!({"id":id, "sessionId":"replacement-session"}))
        .unwrap();
    files
        .save(&json!({"id":id, "cuemeshChannelId":null}))
        .unwrap();
    let cleared = files.load().unwrap();
    assert!(cleared[0].cuemesh_channel_id.is_none() && cleared[0].session_id.is_none());
    assert!(matches!(
        feed_dispatch_target(id, &original, &cleared),
        Err(("changed", _))
    ));
    peer.assert_idle();
}

#[test]
fn only_the_local_main_workbench_can_manage_or_dispatch_bindings() {
    use super::channel_bindings::local_workbench;
    let dev = Url::parse("http://127.0.0.1:1420").unwrap();
    let local = Url::parse("https://tauri.localhost/index.html").unwrap();
    assert!(local_workbench("main", "main", &local, None));
    assert!(local_workbench("main", "main", &dev, Some(&dev)));
    assert!(!local_workbench("main", "main", &dev, None));
    assert!(!local_workbench("main", "tray", &local, None));
    assert!(!local_workbench("child", "main", &local, None));
    for origin in [
        "https://tauri.localhost.invalid/",
        "http://127.0.0.1:1421/",
        "https://user@tauri.localhost/",
    ] {
        assert!(!local_workbench(
            "main",
            "main",
            &Url::parse(origin).unwrap(),
            Some(&dev)
        ));
    }
}
