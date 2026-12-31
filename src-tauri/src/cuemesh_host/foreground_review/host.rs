//! Single-use authorization for one locally confirmed foreground operation.
//! No proof, transport handle or provider command is exposed through the WebView.
use super::super::desktop_engines::PolicyProgram;
use super::super::{management, CueMeshHostManager};
use axum::{
    body::{to_bytes, Body},
    http::{Method, Request, StatusCode},
    Router,
};
use cuemesh_server::{AppState, DesktopForeground, DesktopPolicyAction, DesktopPolicyScope};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{sync::Arc, time::Duration};
use tower::ServiceExt;

const DENIED: &str = "policy_forbidden";
const STALE: &str = "policy_stale";
const UNKNOWN: &str = "policy_unverified";

pub(crate) struct Host {
    instance: String,
    router: Router,
    proof: DesktopForeground,
    launchers: Vec<(String, String)>,
    active: tokio::sync::Mutex<()>,
}

pub(crate) fn attach(
    state: AppState,
    main: Option<usize>,
    programs: &[PolicyProgram],
) -> Result<(AppState, Option<Arc<Host>>), String> {
    if main.is_none() || programs.is_empty() || state.mode != "local" || state.token.is_some() {
        return super::protect(state).map(|protected| (protected, None));
    }
    let mut entries = programs
        .iter()
        .map(|(id, provider, program, script)| {
            (id.as_str(), *provider, program.as_path(), script.as_deref())
        })
        .collect::<Vec<_>>();
    // The companion local driver is provisioned by CueMesh, separately
    // from WorkBuddy HTTP. Never enroll a manifest that reuses its name.
    if let Some((_, provider, program, script)) = programs
        .iter()
        .find(|(id, provider, _, _)| id == "codebuddy" && *provider == "workbuddy-code")
    {
        let directory = state.directory.set();
        let built_in = directory.manifests_for("workbuddy").is_empty()
            && directory
                .team
                .agents
                .iter()
                .filter(|row| row.id == "workbuddy")
                .count()
                == 1
            && state.directory.agent("workbuddy").is_ok_and(|agent| {
                agent.enabled != Some(false)
                    && agent.entrypoints.get("acp").is_some_and(|entry| {
                        entry.endpoint.is_none()
                            && entry
                                .extra
                                .get("local_runtime_default")
                                .and_then(|val| val.as_bool())
                                == Some(true)
                            && entry
                                .command
                                .as_ref()
                                .and_then(|cmd| cmd.first())
                                .is_some_and(|program| program == "codebuddy")
                    })
            });
        if built_in {
            entries.push(("workbuddy", *provider, program.as_path(), script.as_deref()));
        }
    }
    let (protected, proof) = state
        .with_desktop_foreground_launchers(&entries)
        .map_err(|_| "Failed to bind local session policy".to_owned())?;
    let host = Host {
        instance: protected.instance_id.clone(),
        router: cuemesh_server::router(protected.clone()),
        proof,
        launchers: entries
            .iter()
            .map(|(agent, provider, _, _)| ((*agent).to_owned(), (*provider).to_owned()))
            .collect(),
        active: tokio::sync::Mutex::new(()),
    };
    Ok((protected, Some(Arc::new(host))))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Invocation {
    origin: String,
    scope: DesktopPolicyScope,
    action: Action,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
enum Action {
    Inspect {},
    Configure {},
    Submit { content: String, options: Options },
}

#[derive(Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
struct Options {
    model: Option<String>,
    effort: Option<String>,
    tier: Option<String>,
}

fn identifier(value: &str) -> bool {
    (1..=200).contains(&value.len())
        && value != "."
        && value != ".."
        && value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
}

fn mode(scope: &DesktopPolicyScope) -> Result<&'static str, &'static str> {
    if !identifier(&scope.session_id)
        || scope.session_id.starts_with("personal_")
        || !identifier(&scope.agent_id)
        || scope.account_id != "default"
        || scope.expected_revision >= 9_007_199_254_740_991
    {
        return Err(DENIED);
    }
    match scope.provider.as_str() {
        "codex-app-server" => Ok("danger-full-access"),
        "claude-cli" => Ok("bypassPermissions"),
        "antigravity-acp" | "workbuddy-code" => Ok("fullAccess"),
        _ => Err(DENIED),
    }
}

impl Action {
    fn content(&self) -> Result<Option<&str>, &'static str> {
        match self {
            Self::Submit { content, options } => {
                if content.trim().is_empty()
                    || content.chars().count() > 4096
                    || content.chars().any(|c| {
                        (c.is_control() && !matches!(c, '\r' | '\n' | '\t'))
                            || matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
                    })
                    || [&options.model, &options.effort, &options.tier]
                        .into_iter()
                        .flatten()
                        .any(|v| {
                            v.trim().is_empty() || v.len() > 256 || v.chars().any(char::is_control)
                        })
                {
                    return Err(DENIED);
                }
                Ok(Some(content))
            }
            _ => Ok(None),
        }
    }
}

fn ask(main: usize, scope: &DesktopPolicyScope, content: Option<&str>) -> bool {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        MessageBoxW, IDYES, MB_DEFBUTTON2, MB_ICONWARNING, MB_YESNO,
    };
    let language = unsafe { windows_sys::Win32::Globalization::GetUserDefaultUILanguage() } & 0x3ff;
    let (question, warning) = match (language, content.is_some()) {
        (4, false) => ("为此会话设置完全访问？", "允许在工作区外读写文件、运行命令和联网。每次发送仍需本机确认。"),
        (4, true) => ("以完全访问权限发送本次请求？", "此请求可以在工作区外读写文件、运行命令和联网。"),
        (17, false) => ("この会話にフルアクセスを設定しますか？", "作業領域外の読み書き、コマンド実行、通信を許可します。送信時にも確認が必要です。"),
        (17, true) => ("フルアクセスでこのリクエストを送信しますか？", "作業領域外の読み書き、コマンド実行、通信を許可します。"),
        (_, false) => ("Set full access for this chat?", "Allows commands, network use and file changes outside the workspace. Each send still requires local confirmation."),
        (_, true) => ("Send this request with full access?", "This request can run commands, use the network and change files outside the workspace."),
    };
    let prompt = format!(
        "{question}\n\n{warning}\n\n{} / {}\n{}\n\n{}",
        scope.agent_id,
        scope.provider,
        scope.session_id,
        content.unwrap_or_default()
    );
    let text = prompt.encode_utf16().chain([0]).collect::<Vec<_>>();
    let title = "DCC Buddy".encode_utf16().chain([0]).collect::<Vec<_>>();
    // SAFETY: the checked main window owns the modal. Both strings live through the call.
    unsafe {
        MessageBoxW(
            main as _,
            text.as_ptr(),
            title.as_ptr(),
            MB_YESNO | MB_ICONWARNING | MB_DEFBUTTON2,
        ) == IDYES
    }
}

impl Host {
    async fn invoke(
        &self,
        scope: DesktopPolicyScope,
        action: Action,
        main: usize,
        current: impl Fn() -> bool + Send + Sync + 'static,
    ) -> Result<Value, &'static str> {
        let _active = self.active.try_lock().map_err(|_| "policy_busy")?;
        let selected = mode(&scope)?;
        if !self
            .launchers
            .iter()
            .any(|(agent, provider)| agent == &scope.agent_id && provider == &scope.provider)
        {
            return Err("policy_no_launcher");
        }
        let content = action.content()?.map(str::to_owned);
        if !current() {
            return Err(STALE);
        }
        if !matches!(action, Action::Inspect {}) {
            let review = scope.clone();
            let shown = content.clone();
            let accepted =
                tokio::task::spawn_blocking(move || ask(main, &review, shown.as_deref()))
                    .await
                    .map_err(|_| DENIED)?;
            if !accepted {
                return Err("policy_cancelled");
            }
        }
        if !current() {
            return Err(STALE);
        }
        self.route(scope, action, selected, content, current).await
    }

    async fn route(
        &self,
        scope: DesktopPolicyScope,
        action: Action,
        selected: &'static str,
        content: Option<String>,
        current: impl Fn() -> bool + Send + Sync + 'static,
    ) -> Result<Value, &'static str> {
        let path = format!("/api/v1/sessions/{}", scope.session_id);
        let key = uuid::Uuid::new_v4().to_string();
        let (method, path, payload) = match &action {
            Action::Inspect {} => (Method::GET, format!("{path}/policy"), Body::empty()),
            Action::Configure {} => (Method::PUT, format!("{path}/policy"), Body::from(json!({
                "session_id":scope.session_id, "account_id":scope.account_id,
                "expected_revision":scope.expected_revision, "permission_mode":selected
            }).to_string())),
            Action::Submit { content, options } => (Method::POST, format!("{path}/runs"), Body::from(json!({
                "content":content, "options":options, "full_access":scope,
                "context":{"kind":"other","app":"dcc-buddy","attrs":{"input_modality":"text"}}
            }).to_string())),
        };
        let mut request = Request::builder()
            .method(method)
            .uri(path)
            .header("content-type", "application/json")
            .header("idempotency-key", &key)
            .body(payload)
            .map_err(|_| DENIED)?;
        let expected = scope.clone();
        let submit = matches!(action, Action::Submit { .. });
        let configure = matches!(action, Action::Configure {});
        self.proof.bind(&mut request, move |actual, check| {
            current()
                && *actual == expected
                && match check {
                    DesktopPolicyAction::Inspect => !submit && !configure,
                    DesktopPolicyAction::Configure => configure,
                    DesktopPolicyAction::Submit {
                        key: id,
                        content: text,
                    } => submit && id == key && content.as_deref() == Some(text),
                    DesktopPolicyAction::Dispatch { key: id, run_id } => {
                        submit && id == key && identifier(run_id)
                    }
                }
        });
        tokio::time::timeout(Duration::from_secs(25), async {
            let response = self
                .router
                .clone()
                .oneshot(request)
                .await
                .map_err(|_| UNKNOWN)?;
            if response.status()
                != if submit {
                    StatusCode::ACCEPTED
                } else {
                    StatusCode::OK
                }
            {
                return Err(if response.status() == StatusCode::CONFLICT {
                    "policy_conflict"
                } else {
                    DENIED
                });
            }
            let bytes = to_bytes(response.into_body(), 512 * 1024)
                .await
                .map_err(|_| UNKNOWN)?;
            let reply: Value = serde_json::from_slice(&bytes).map_err(|_| UNKNOWN)?;
            if reply["session_id"] != scope.session_id {
                return Err(STALE);
            }
            if submit {
                if reply["agent_id"] != scope.agent_id
                    || reply["full_access"] != json!(scope)
                    || reply["status"] != "running"
                    || reply["attempts"] != 1
                    || !reply["id"].as_str().is_some_and(identifier)
                {
                    return Err(UNKNOWN);
                }
                return Ok(
                    json!({"id":reply["id"], "status":"running", "agent_id":scope.agent_id,
                    "session_id":scope.session_id, "full_access":scope}),
                );
            }
            let revision = scope.expected_revision + u64::from(configure);
            if reply["provider"] != scope.provider
                || reply["account_id"] != scope.account_id
                || reply["revision"] != revision
                || reply["revoked"] != false
                || reply["capabilities"]["full_access_per_run"] != true
                || (configure
                    && (reply["sync_state"] != "configured"
                        || reply["configured"]["permission_mode"] != selected))
            {
                return Err(STALE);
            }
            Ok(json!({"scope":scope,"revision":revision,"verified":true}))
        })
        .await
        .map_err(|_| UNKNOWN)?
    }
}

#[tauri::command]
pub(crate) async fn desktop_foreground_policy(
    webview: tauri::Webview,
    request: tauri::ipc::Request<'_>,
    host: tauri::State<'_, Arc<CueMeshHostManager>>,
) -> Result<Value, &'static str> {
    let tauri::ipc::InvokeBody::Json(raw) = request.body() else {
        return Err(DENIED);
    };
    if ["authorization", "proxy-authorization", "x-cuemesh-token"]
        .iter()
        .any(|header| request.headers().contains_key(*header))
    {
        return Err(DENIED);
    }
    let invocation: Invocation = serde_json::from_value(raw.clone()).map_err(|_| DENIED)?;
    let (main, instance, current) =
        management::foreground_caller(&host, &webview, &invocation.origin)?;
    let owner = host
        .owned
        .lock()
        .map_err(|_| STALE)?
        .as_ref()
        .and_then(|server| server.foreground.clone())
        .ok_or("policy_no_launcher")?;
    if owner.instance != instance {
        return Err(STALE);
    }
    let submitting = matches!(invocation.action, Action::Submit { .. });
    let reply = owner
        .invoke(invocation.scope, invocation.action, main, current)
        .await?;
    if submitting {
        management::verify_run_recipient(&host, &webview, &invocation.origin, main, &instance)?;
        return Ok(reply);
    }
    let (_, active, _) = management::foreground_caller(&host, &webview, &invocation.origin)?;
    if active != instance {
        return Err(STALE);
    }
    Ok(reply)
}

#[cfg(test)]
mod tests {
    use super::super::tests::{Fixture, AGENT, SESSION};
    use super::*;

    fn scope(provider: &str) -> DesktopPolicyScope {
        DesktopPolicyScope {
            agent_id: AGENT.to_owned(),
            session_id: SESSION.to_owned(),
            account_id: "default".to_owned(),
            provider: provider.to_owned(),
            expected_revision: 0,
        }
    }

    #[test]
    fn only_accepts_direct_text_and_explicit_local_provider_scopes() {
        for (provider, expected) in [
            ("codex-app-server", "danger-full-access"),
            ("claude-cli", "bypassPermissions"),
            ("antigravity-acp", "fullAccess"),
            ("workbuddy-code", "fullAccess"),
        ] {
            assert_eq!(mode(&scope(provider)), Ok(expected));
        }
        assert_eq!(mode(&scope("generic-acp")), Err(DENIED));
        for id in ["", ".", "..", "personal_inbox", "other/run", "a?b", "a#b"] {
            let mut invalid = scope("claude-cli");
            invalid.session_id = id.to_owned();
            assert_eq!(mode(&invalid), Err(DENIED));
        }
        for value in [
            json!({"kind":"submit","content":"text","options":{"permission_mode":"auto"}}),
            json!({"kind":"submit","content":"text","options":{},"context":{"kind":"voice"}}),
            json!({"kind":"configure","confirmed":true}),
        ] {
            assert!(serde_json::from_value::<Action>(value).is_err());
        }
        for value in ["\u{202e}text", "value\0", "   ", &"a".repeat(4097)] {
            let action: Action =
                serde_json::from_value(json!({"kind":"submit","content":value,"options":{}}))
                    .unwrap();
            assert!(action.content().is_err());
        }
    }

    #[tokio::test]
    async fn embedded_router_attests_the_selected_scope_and_rejects_stale_proof() {
        for provider in [
            "codex-app-server",
            "claude-cli",
            "antigravity-acp",
            "workbuddy-code",
        ] {
            let f = Fixture::with_provider(false, provider).await;
            let programs = [(
                AGENT.to_owned(),
                provider,
                std::env::current_exe().unwrap(),
                None,
            )];
            let (state, host) = attach(f.state.clone(), Some(1), &programs).unwrap();
            let host = host.unwrap();
            let scope = scope(provider);
            let mut missing = scope.clone();
            missing.agent_id = "another-agent".into();
            assert_eq!(
                host.invoke(missing, Action::Inspect {}, 1, || true).await,
                Err("policy_no_launcher")
            );
            let selected = mode(&scope).unwrap();
            let read = host
                .invoke(scope.clone(), Action::Inspect {}, 1, || true)
                .await
                .unwrap();
            assert_eq!(read, json!({"scope":scope,"verified":true,"revision":0}));
            assert_eq!(
                host.invoke(scope.clone(), Action::Inspect {}, 1, || false)
                    .await,
                Err(STALE)
            );
            let mut other = scope.clone();
            other.agent_id = "other".into();
            assert!(host
                .invoke(other, Action::Inspect {}, 1, || true)
                .await
                .is_err());
            // Only the private in-memory router is exercised. No windows, runtime or live grant.
            let saved = host
                .route(scope.clone(), Action::Configure {}, selected, None, || true)
                .await
                .unwrap();
            assert_eq!(saved, json!({"scope":scope,"verified":true,"revision":1}));
            assert!(host
                .route(scope.clone(), Action::Configure {}, selected, None, || true)
                .await
                .is_err());
            let (status, public) = super::super::tests::request(
                &state,
                Method::GET,
                super::super::tests::POLICY,
                Value::Null,
            )
            .await;
            assert_eq!(status, StatusCode::OK);
            assert_eq!(public["configured"]["permission_mode"], selected);
            assert_ne!(public["capabilities"]["full_access_per_run"], true);
            assert_eq!(public["revision"], 1);
            f.assert_no_turn().await;
        }
    }
}
