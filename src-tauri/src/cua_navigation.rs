//! Opt-in local navigation. Only an internal one-shot ticket crosses the event bus.
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::io;
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{Emitter, EventTarget, Manager, Webview, WebviewWindow};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::windows::named_pipe::{NamedPipeServer, ServerOptions};
use tokio::sync::oneshot;
use tokio::time::timeout;
use uuid::Uuid;

const ENV: &str = "DCC_BUDDY_CUA_TOKEN";
const LIMIT: usize = 4096;
const IO_WAIT: Duration = Duration::from_secs(1);
type Code = &'static str;

fn valid_token(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

pub(super) fn take_token() -> Option<String> {
    // Single-threaded startup, before WebView2 or sidecar creation.
    let token = std::env::var_os(ENV)?;
    std::env::remove_var(ENV);
    token.into_string().ok().filter(|s| valid_token(s))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    v: u8,
    id: String,
    pid: u32,
    hwnd: u64,
    token: String,
    op: String,
    tab: Option<String>,
    revision: Option<String>,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Page {
    Outside,
    #[serde(rename = "assistant/workbench")]
    AssistantWorkbench,
    General,
    Appearance,
    Language,
    Window,
    Automations,
    Computer,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Snapshot {
    accepted: bool,
    active: Page,
    revision: String,
}

#[derive(Clone, Serialize, Default)]
pub(super) struct Action {
    tab: Option<Page>,
    revision: Option<String>,
}

fn uuid(s: &str) -> bool {
    s.len() == 36 && Uuid::parse_str(s).is_ok()
}

impl Request {
    fn validate(&self, hwnd: u64, token: &str) -> Result<Action, Code> {
        if self.v != 1 || !uuid(&self.id) {
            return Err("invalid_request");
        }
        if !valid_token(&self.token)
            || self
                .token
                .bytes()
                .zip(token.bytes())
                .fold(0u8, |diff, (a, b)| diff | (a ^ b))
                != 0
        {
            return Err("unauthorized");
        }
        if self.pid != std::process::id() || self.hwnd != hwnd {
            return Err("target_mismatch");
        }
        match (self.op.as_str(), &self.tab, &self.revision) {
            ("state", None, None) => Ok(Action::default()),
            ("navigate", Some(tab), Some(revision)) => {
                let page: Page = serde_json::from_value(json!(tab)).map_err(|_| "invalid_tab")?;
                if page == Page::Outside {
                    return Err("invalid_tab");
                }
                Ok(Action {
                    tab: Some(page),
                    revision: Some(revision.clone()),
                })
            }
            _ => Err("invalid_request"),
        }
    }
}

#[derive(Clone, Serialize)]
struct Ticket {
    nonce: String,
    issued_at: u64,
}

struct Pending {
    nonce: String,
    action: Option<Action>,
    tx: oneshot::Sender<Snapshot>,
}

#[derive(Default)]
struct Bridge(Mutex<Option<Pending>>);

fn main_only(window: &Webview) -> Result<tauri::State<'_, Arc<Bridge>>, Code> {
    if window.label() != "main" || window.window().label() != "main" {
        return Err("unavailable");
    }
    window.try_state::<Arc<Bridge>>().ok_or("unavailable")
}

// A synthetic event cannot select a page. The main webview must redeem a
// live native ticket exactly once, then reply against that same ticket.
#[tauri::command]
pub(super) fn cua_navigation_claim(window: Webview, nonce: String) -> Result<Action, Code> {
    let bridge = main_only(&window)?;
    let mut pending = bridge.inner().0.lock().map_err(|_| "unavailable")?;
    pending
        .as_mut()
        .filter(|p| p.nonce == nonce)
        .and_then(|p| p.action.take())
        .ok_or("unavailable")
}

#[tauri::command]
pub(super) fn cua_navigation_reply(
    window: Webview,
    nonce: String,
    snapshot: Snapshot,
) -> Result<(), Code> {
    let bridge = main_only(&window)?;
    let mut pending = bridge.inner().0.lock().map_err(|_| "unavailable")?;
    if !uuid(&snapshot.revision)
        || !pending
            .as_ref()
            .is_some_and(|p| p.nonce == nonce && p.action.is_none())
    {
        return Err("unavailable");
    }
    pending
        .take()
        .ok_or("unavailable")?
        .tx
        .send(snapshot)
        .map_err(|_| "unavailable")
}

impl Bridge {
    async fn dispatch(&self, window: &WebviewWindow, action: Action) -> Result<Snapshot, Code> {
        let nonce = Uuid::new_v4().to_string();
        let issued_at = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64;
        let (tx, rx) = oneshot::channel();
        *self.0.lock().map_err(|_| "unavailable")? = Some(Pending {
            nonce: nonce.clone(),
            action: Some(action),
            tx,
        });
        let result = if window
            .emit_to(
                EventTarget::webview("main"),
                "dcc-buddy-cua-request",
                Ticket { nonce, issued_at },
            )
            .is_ok()
        {
            timeout(Duration::from_secs(3), rx)
                .await
                .map_err(|_| "timeout")
                .and_then(|r| r.map_err(|_| "unavailable"))
        } else {
            Err("unavailable")
        };
        self.0.lock().map_err(|_| "unavailable")?.take();
        result
    }
}

async fn execute<F>(action: Action, mut dispatch: impl FnMut(Action) -> F) -> Result<Snapshot, Code>
where
    F: std::future::Future<Output = Result<Snapshot, Code>>,
{
    let before = dispatch(Action::default()).await?;
    let Some(tab) = action.tab else {
        return Ok(before);
    };
    if !before.accepted || action.revision.as_ref() != Some(&before.revision) {
        return Err("stale_revision");
    }
    // Selection can precede the Suspense content commit. Even a same-tab
    // request needs a renderer acknowledgement, with its revision preserved.
    let after = dispatch(action).await?;
    let same_tab = tab == before.active;
    if !after.accepted || after.active != tab || (after.revision == before.revision) != same_tab {
        return Err("stale_revision");
    }
    Ok(after)
}

fn response(hwnd: u64, id: &str, result: Result<Snapshot, Code>) -> Value {
    let mut value = json!({"v":1,"id":id,"pid":std::process::id(),"hwnd":hwnd,"ok":result.is_ok()});
    match result {
        Ok(snapshot) => {
            value["accepted"] = json!(snapshot.accepted);
            value["active"] = json!(snapshot.active);
            value["revision"] = json!(snapshot.revision);
        }
        Err(code) => value["error"] = json!(code),
    }
    value
}

async fn exchange(
    mut pipe: NamedPipeServer,
    window: &WebviewWindow,
    bridge: &Bridge,
    hwnd: u64,
    token: &str,
) -> io::Result<()> {
    let mut line = Vec::new();
    let mut reader = BufReader::new((&mut pipe).take(LIMIT as u64));
    timeout(IO_WAIT, reader.read_until(b'\n', &mut line)).await??;
    let request = if line.last() == Some(&b'\n') && reader.buffer().is_empty() {
        serde_json::from_slice::<Request>(&line).ok()
    } else {
        None
    };
    drop(reader);
    let id = request
        .as_ref()
        .map(|r| r.id.as_str())
        .filter(|s| uuid(s))
        .unwrap_or("00000000-0000-0000-0000-000000000000");
    let result = match request
        .as_ref()
        .ok_or("invalid_request")
        .and_then(|r| r.validate(hwnd, token))
    {
        Ok(action) => {
            if action.tab == Some(Page::AssistantWorkbench) {
                // Reuse the normal tray restore path. This only changes native window
                // visibility/focus and never synthesizes mouse input.
                crate::tray::show_main_window(window.app_handle());
            }
            execute(action, |request| bridge.dispatch(window, request)).await
        }
        Err(code) => Err(code),
    };
    let reply = format!("{}\n", response(hwnd, id, result));
    timeout(IO_WAIT, pipe.write_all(reply.as_bytes())).await??;
    Ok(())
}

pub(super) fn start(window: &WebviewWindow, token: String) {
    let Ok(handle) = window.hwnd() else { return };
    let hwnd = handle.0 as usize as u64;
    if hwnd == 0 || window.label() != "main" {
        return;
    }
    let name = format!(r"\\.\pipe\dcc-buddy-cua-v1-{}-{hwnd}", std::process::id());
    let bridge = Arc::new(Bridge::default());
    window.manage(bridge.clone());
    let window = window.clone();
    tauri::async_runtime::spawn(async move {
        let mut options = ServerOptions::new();
        options
            .reject_remote_clients(true)
            .first_pipe_instance(true);
        let Ok(mut listener) = options.create(&name) else {
            return;
        };
        options.first_pipe_instance(false);
        // Keep the name reserved across clients and serialize revision checks.
        loop {
            if listener.connect().await.is_err() {
                return;
            }
            let Ok(next) = options.create(&name) else {
                return;
            };
            let pipe = std::mem::replace(&mut listener, next);
            let _ = exchange(pipe, &window, &bridge, hwnd, &token).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request() -> Request {
        Request {
            v: 1,
            id: Uuid::new_v4().to_string(),
            pid: std::process::id(),
            hwnd: 123,
            token: "aB".repeat(32),
            op: "state".into(),
            tab: None,
            revision: None,
        }
    }

    #[test]
    fn exact_opt_in_and_bound_target() {
        let mut r = request();
        let token = r.token.clone();
        assert!(valid_token(&token));
        for invalid in ["", &token[..63], &format!("{token} "), &"z".repeat(64)] {
            assert!(!valid_token(invalid));
        }
        assert!(r.validate(123, &token).is_ok());
        assert_eq!(r.validate(123, &"b".repeat(64)).err(), Some("unauthorized"));
        assert_eq!(r.validate(124, &token).err(), Some("target_mismatch"));
        r.pid = 0;
        assert_eq!(r.validate(123, &token).err(), Some("target_mismatch"));
    }

    #[test]
    fn settings_and_workbench_destinations_require_a_revision() {
        let mut r = request();
        r.op = "navigate".into();
        r.tab = Some("general".into());
        assert!(r.validate(123, &r.token).is_err());
        r.revision = Some(Uuid::new_v4().to_string());
        for tab in [
            "assistant/workbench",
            "general",
            "appearance",
            "language",
            "window",
            "automations",
            "computer",
        ] {
            r.tab = Some(tab.into());
            assert!(r.validate(123, &r.token).is_ok());
        }
        for tab in ["outside", "debug", "General", ""] {
            r.tab = Some(tab.into());
            assert_eq!(r.validate(123, &r.token).err(), Some("invalid_tab"));
        }
    }

    #[test]
    fn same_tab_needs_renderer_acknowledgement_with_the_original_revision() {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .build()
            .unwrap();
        for tab in [Page::Computer, Page::Automations] {
            let revision = Uuid::new_v4().to_string();
            let action = Action {
                tab: Some(tab),
                revision: Some(revision.clone()),
            };
            let snapshot = || Snapshot {
                accepted: true,
                active: tab,
                revision: revision.clone(),
            };
            let run = |ack: Result<Snapshot, Code>| {
                let mut replies = [Ok(snapshot()), ack].into_iter();
                runtime.block_on(execute(action.clone(), |request| {
                    assert_eq!(
                        request.tab,
                        if replies.len() == 2 { None } else { Some(tab) }
                    );
                    std::future::ready(replies.next().unwrap())
                }))
            };
            assert_eq!(run(Err("timeout")).err(), Some("timeout"));
            assert_eq!(run(Ok(snapshot())).unwrap().revision, revision);
            let changed = Snapshot {
                revision: Uuid::new_v4().to_string(),
                ..snapshot()
            };
            assert_eq!(run(Ok(changed)).err(), Some("stale_revision"));
            let rejected = Snapshot {
                accepted: false,
                ..snapshot()
            };
            assert_eq!(run(Ok(rejected)).err(), Some("stale_revision"));
        }
    }

    #[test]
    fn errors_only_return_closed_fields() {
        let r = request();
        let reply = response(r.hwnd, &r.id, Err("stale_revision"));
        assert_eq!(
            reply,
            json!({"v":1,"pid":r.pid,"hwnd":123,"id":r.id,"ok":false,"error":"stale_revision"})
        );
    }
}
