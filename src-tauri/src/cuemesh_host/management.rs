//! The private router shares the guarded embedded state. The only client
//! interface is a small typed operation set, never the underlying transport.
mod operation;
#[cfg(test)]
mod tests;
#[cfg(windows)]
mod window;

use axum::body::to_bytes;
use cuemesh_server::{AppState, DesktopManagement};
use operation::{Invocation, Operation};
use serde::Serialize;
use serde_json::{json, Value};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use std::time::Duration;

const LEAD: &str = "voxy-lead";
const DENIED: &str = "management_denied";
const STALE: &str = "management_stale";
const INVALID: &str = "management_invalid";
#[cfg(windows)]
const UNAVAILABLE: &str = "management_unavailable";
const UNCERTAIN: &str = "management_uncertain";

fn workbench_url(url: &tauri::Url) -> bool {
    matches!(
        url.as_str(),
        "http://tauri.localhost/"
            | "http://tauri.localhost/index.html"
            | "https://tauri.localhost/"
            | "https://tauri.localhost/index.html"
    )
}

// Called only after Sources verified the shipped file through composition.
// The role is confined to this directory instance. Never rewrite a manifest.
fn mark_lead(set: &mut cuemesh_manifest::ManifestSet) -> bool {
    let sources = set.manifests_for(LEAD);
    let [source] = sources.as_slice() else {
        return false;
    };
    if source.id != "dcc-desktop-voxy-lead"
        || source.path != "desktop-voxy-lead.cuemesh.yaml"
        || source.agent_ids.len() != 1
        || source.agent_ids[0] != LEAD
    {
        return false;
    }
    let mut matches = set.team.agents.iter_mut().filter(|row| row.id == LEAD);
    let Some(agent) = matches.next() else {
        return false;
    };
    if matches.next().is_some()
        || agent.enabled == Some(false)
        || agent.role.as_deref().is_some_and(|role| role != "lead")
    {
        return false;
    }
    let Some(acp) = agent.entrypoints.get("acp") else {
        return false;
    };
    if acp.endpoint.is_some()
        || acp.extra.contains_key("studio_dcc_agent")
        || acp
            .extra
            .get("automation_tools")
            .is_some_and(|v| v.as_bool() != Some(true))
        || acp
            .command
            .as_ref()
            .and_then(|c| c.first())
            .is_none_or(|program| program.trim().is_empty())
    {
        return false;
    }
    agent.role = Some("lead".to_owned());
    true
}

#[derive(Serialize)]
pub(crate) struct Reply {
    status: u16,
    body: Value,
}

struct Bridge {
    service: DesktopManagement,
    instance: String,
    origin: String,
    main: usize,
    lead: Option<&'static str>,
    attached: AtomicBool,
    revoked: AtomicBool,
}

/// Only the owned server holds this lifetime. In-flight clones cannot keep
/// authority after this owner is detached, even while HTTP is draining.
pub(super) struct Owner(Arc<Bridge>);

impl Drop for Owner {
    fn drop(&mut self) {
        self.0.revoke();
    }
}

pub(super) fn attach(
    state: AppState,
    main: Option<usize>,
    verified_lead: bool,
) -> (AppState, Option<Owner>) {
    let Some(main) = main.filter(|hwnd| *hwnd != 0) else {
        return (state, None);
    };
    if state.mode != "local"
        || state.token.is_some()
        || !state
            .bind
            .parse::<std::net::SocketAddr>()
            .is_ok_and(|addr| addr.ip() == std::net::Ipv4Addr::LOCALHOST && addr.port() != 0)
    {
        return (state, None);
    }

    // Never put the private router or its credential on a listener. A custom
    // or disabled lead cannot prevent the owner's library from working.
    let register = |ids: &[&str]| state.clone().with_desktop_management(ids).ok();
    let registered = verified_lead
        .then(|| register(&[LEAD]))
        .flatten()
        .map(|pair| (pair, Some(LEAD)))
        .or_else(|| register(&[]).map(|pair| (pair, None)));
    let Some(((public, service), lead)) = registered else {
        return (state, None);
    };
    let owner = Owner(Arc::new(Bridge {
        service,
        instance: public.instance_id.clone(),
        origin: format!("http://{}", public.bind),
        main,
        lead,
        attached: AtomicBool::new(false),
        revoked: AtomicBool::new(false),
    }));
    (public, Some(owner))
}

impl Bridge {
    fn chat_available(&self, status: &super::CueMeshHostStatus) -> bool {
        self.lead == Some(LEAD) && self.matches_status(status)
    }

    fn matches_status(&self, status: &super::CueMeshHostStatus) -> bool {
        status.online
            && status.mode == "inproc"
            && !status.lan_enabled
            && !status.token_required
            && status.sse_token.is_none()
            && status.port != 0
            && status.bind == format!("127.0.0.1:{}", status.port)
            && status.loopback_url == self.origin
            && self.origin == format!("http://{}", status.bind)
            && !self.instance.is_empty()
            && !self.revoked.load(Ordering::Acquire)
    }

    fn revoke(&self) {
        if !self.revoked.swap(true, Ordering::AcqRel) {
            self.service.revoke();
        }
    }

    fn check(&self, origin: &str, main: usize) -> Result<(), &'static str> {
        if self.revoked.load(Ordering::Acquire) || self.origin != origin || self.main != main {
            return Err(STALE);
        }
        Ok(())
    }

    async fn invoke(&self, invocation: Invocation, main: usize) -> Result<Reply, &'static str> {
        self.check(&invocation.origin, main)?;
        self.attached.store(true, Ordering::Release);
        let operation = invocation.prepare(&self.instance, self.lead)?;
        self.check(&invocation.origin, main)?;
        let Operation::Send(request) = operation else {
            return Ok(Reply {
                status: 200,
                body: json!({"instanceId": self.instance, "leadAgentId": self.lead}),
            });
        };
        let result = tokio::time::timeout(Duration::from_secs(15), async {
            let response = self.service.request(*request).await.map_err(|_| DENIED)?;
            let status = response.status();
            if status.is_redirection()
                || response.headers().contains_key("set-cookie")
                || response.headers().contains_key("authorization")
            {
                return Err(UNCERTAIN);
            }
            let bytes = to_bytes(response.into_body(), 4 * 1024 * 1024)
                .await
                .map_err(|_| UNCERTAIN)?;
            let body: Value = serde_json::from_slice(&bytes).map_err(|_| UNCERTAIN)?;
            if !body.is_object() {
                return Err(UNCERTAIN);
            }
            Ok(Reply {
                status: status.as_u16(),
                body,
            })
        })
        .await
        .map_err(|_| UNCERTAIN)??;
        self.check(&invocation.origin, main)?;
        invocation.verify_response(result)
    }
}

#[cfg(windows)]
pub(super) use window::{capture, main_window, verified_lead};

#[cfg(windows)]
fn registered(
    host: &super::CueMeshHostManager,
    webview: &tauri::Webview,
    status: &super::CueMeshHostStatus,
) -> Result<Arc<Bridge>, &'static str> {
    let bridge = host.management_bridge()?;
    if !bridge.matches_status(status) {
        return Err(STALE);
    }
    window::bound_caller(webview, &bridge)?;
    if !Arc::ptr_eq(&host.management_bridge()?, &bridge) {
        return Err(STALE);
    }
    Ok(bridge)
}

#[cfg(windows)]
fn current(
    host: &super::CueMeshHostManager,
    webview: &tauri::Webview,
    status: &super::CueMeshHostStatus,
) -> Result<Arc<Bridge>, &'static str> {
    let bridge = registered(host, webview, status)?;
    window::require_focus(webview, bridge.main)?;
    Ok(bridge)
}

/// A running turn already exists. Keep its ID available to its original
/// window even if the operator has switched focus since dispatch.
#[cfg(windows)]
pub(super) fn verify_run_recipient(
    host: &super::CueMeshHostManager,
    webview: &tauri::Webview,
    origin: &str,
    main: usize,
    instance: &str,
) -> Result<(), &'static str> {
    let bridge = registered(host, webview, &host.snapshot())?;
    bridge.check(origin, main)?;
    if bridge.instance != instance {
        return Err(STALE);
    }
    Ok(())
}

#[cfg(windows)]
pub(super) fn foreground_caller(
    host: &super::CueMeshHostManager,
    webview: &tauri::Webview,
    origin: &str,
) -> Result<(usize, String, impl Fn() -> bool + Send + Sync + 'static), &'static str> {
    if !window::production() {
        return Err("policy_host_profile");
    }
    let bridge = registered(host, webview, &host.snapshot()).map_err(|reason| match reason {
        UNAVAILABLE => "policy_unmanaged",
        STALE => "policy_stale",
        _ => DENIED,
    })?;
    bridge.check(origin, bridge.main)?;
    window::require_focus(webview, bridge.main).map_err(|_| "policy_focus_required")?;
    let main = bridge.main;
    let instance = bridge.instance.clone();
    Ok((main, instance, move || {
        !bridge.revoked.load(Ordering::Acquire) && window::still_foreground(main)
    }))
}

#[cfg(windows)]
pub(super) fn available(
    host: &super::CueMeshHostManager,
    webview: &tauri::Webview,
    status: &super::CueMeshHostStatus,
) -> bool {
    current(host, webview, status).is_ok_and(|bridge| bridge.chat_available(status))
}

#[cfg(windows)]
pub(crate) fn navigation(webview: &tauri::Webview, url: &tauri::Url) {
    use tauri::Manager;
    let Some(host) = webview.try_state::<Arc<super::CueMeshHostManager>>() else {
        return;
    };
    if !workbench_url(url)
        || host
            .management_bridge()
            .is_ok_and(|bridge| bridge.attached.load(Ordering::Acquire))
    {
        host.disable_management();
    }
}

#[cfg(windows)]
#[tauri::command]
pub(crate) async fn desktop_management(
    webview: tauri::Webview,
    request: tauri::ipc::Request<'_>,
    host: tauri::State<'_, Arc<super::CueMeshHostManager>>,
) -> Result<Reply, &'static str> {
    let tauri::ipc::InvokeBody::Json(raw) = request.body() else {
        return Err(INVALID);
    };
    if !raw.is_object()
        || ["authorization", "proxy-authorization", "x-cuemesh-token"]
            .iter()
            .any(|name| request.headers().contains_key(*name))
    {
        return Err(INVALID);
    }
    let invocation = serde_json::from_value::<Invocation>(raw.clone()).map_err(|_| INVALID)?;
    let bridge = current(&host, &webview, &host.snapshot())?;
    let result = bridge.invoke(invocation, bridge.main).await?;
    if !Arc::ptr_eq(&current(&host, &webview, &host.snapshot())?, &bridge) {
        return Err(STALE);
    }
    Ok(result)
}

#[cfg(windows)]
impl<R: tauri::Runtime> super::CueMeshHostManager<R> {
    fn management_bridge(&self) -> Result<Arc<Bridge>, &'static str> {
        if self.shutting_down.load(Ordering::Acquire)
            || self.management_disabled.load(Ordering::Acquire)
            || crate::desktop_lifecycle::is_draining(&self.app)
        {
            return Err(UNAVAILABLE);
        }
        let owned = self.owned.lock().map_err(|_| UNAVAILABLE)?;
        let server = owned
            .as_ref()
            .filter(|s| {
                !s.lan_enabled
                    && s.token.is_none()
                    && s.bind.ip().is_loopback()
                    && !s.join_handle.is_finished()
            })
            .ok_or(UNAVAILABLE)?;
        let owner = server.management.as_ref().ok_or(UNAVAILABLE)?;
        if owner.0.origin != format!("http://{}", server.bind)
            || owner.0.revoked.load(Ordering::Acquire)
        {
            return Err(STALE);
        }
        Ok(owner.0.clone())
    }

    pub(crate) fn disable_management(&self) {
        self.management_disabled.store(true, Ordering::Release);
        let owned = self
            .owned
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(owner) = owned.as_ref().and_then(|server| server.management.as_ref()) {
            owner.0.revoke();
        }
    }
}
