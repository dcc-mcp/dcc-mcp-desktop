use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Runtime};
use tauri_plugin_shell::process::{CommandChild, CommandEvent};
use tauri_plugin_shell::ShellExt;

pub const MAGPIE_SIDECAR: &str = "magpie-cli";
const MAGPIE_WEB_ADDR: &str = "127.0.0.1:3430";
const MAGPIE_WEB_ORIGIN: &str = "http://127.0.0.1:3430";
const MAGPIE_READY_TIMEOUT: Duration = Duration::from_secs(12);

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum MagpieWebState {
    Unavailable,
    Starting,
    Running,
    Failed,
    Stopped,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct MagpieWebStatus {
    pub state: MagpieWebState,
    pub source: String,
    pub url: Option<String>,
    pub pid: Option<u32>,
    pub last_error: Option<String>,
}

impl MagpieWebStatus {
    fn unavailable(error: impl Into<String>) -> Self {
        Self {
            state: MagpieWebState::Unavailable,
            source: "unavailable".to_string(),
            url: None,
            pid: None,
            last_error: Some(error.into()),
        }
    }

    fn stopped() -> Self {
        Self {
            state: MagpieWebState::Stopped,
            source: "stopped".to_string(),
            url: None,
            pid: None,
            last_error: None,
        }
    }
}

struct MagpieRuntimeState {
    status: MagpieWebStatus,
    child: Option<CommandChild>,
    generation: u64,
}

pub struct MagpieManager<R: Runtime> {
    app: AppHandle<R>,
    state: Arc<Mutex<MagpieRuntimeState>>,
    lifecycle: tokio::sync::Mutex<()>,
    shutting_down: AtomicBool,
}

impl<R: Runtime> MagpieManager<R> {
    pub fn new(app: AppHandle<R>) -> Self {
        Self {
            app,
            state: Arc::new(Mutex::new(MagpieRuntimeState {
                status: MagpieWebStatus::unavailable("Magpie has not been started"),
                child: None,
                generation: 0,
            })),
            lifecycle: tokio::sync::Mutex::new(()),
            shutting_down: AtomicBool::new(false),
        }
    }

    pub async fn ensure_web(&self) -> MagpieWebStatus {
        let _lifecycle = self.lifecycle.lock().await;
        if self.shutting_down.load(Ordering::Acquire) {
            return MagpieWebStatus::stopped();
        }

        if let Some(url) = self.running_url() {
            // A cached URL can outlive the process that served it (for example
            // after CommandEvent::Terminated). Probe before advertising it as
            // Running; a dead address must not be handed to the UI indefinitely.
            if magpie_web_is_alive(&url).await {
                let mut state = lock(&self.state);
                // Nothing else may have cleared the URL while we were probing.
                if state.status.url.as_deref() == Some(url.as_str()) {
                    state.status = MagpieWebStatus {
                        state: MagpieWebState::Running,
                        source: if state.child.is_some() {
                            "bundled".to_string()
                        } else {
                            "existing".to_string()
                        },
                        url: Some(url),
                        pid: state.status.pid,
                        last_error: None,
                    };
                    emit_status(&self.app, &state.status);
                }
                return state.status.clone();
            }
            // The cached management page is unreachable. Drop it and any stale
            // child so the next launch can bind the port and start cleanly.
            {
                let mut state = lock(&self.state);
                if state.status.url.as_deref() == Some(url.as_str()) {
                    if let Some(child) = state.child.take() {
                        let _ = child.kill();
                    }
                    state.status = MagpieWebStatus::stopped();
                    state.status.last_error =
                        Some("Cached Magpie management page is no longer reachable".to_string());
                    emit_status(&self.app, &state.status);
                }
            }
        }

        let (receiver, child) = match self
            .app
            .shell()
            .sidecar(MAGPIE_SIDECAR)
            .map(|command| {
                command
                    .args(["web", "--addr", MAGPIE_WEB_ADDR, "--no-open"])
                    .set_process_group(true)
                    .kill_on_drop(true)
            })
            .and_then(|command| command.spawn())
        {
            Ok(result) => result,
            Err(error) => {
                let mut state = lock(&self.state);
                state.status = MagpieWebStatus::unavailable(format!(
                    "Bundled Magpie CLI is unavailable: {error}"
                ));
                emit_status(&self.app, &state.status);
                return state.status.clone();
            }
        };

        let pid = child.pid();
        let generation = {
            let mut state = lock(&self.state);
            // shutdown() may have flipped the flag after the earlier guard but
            // before the child was spawned. Re-check while holding the state
            // lock: shutdown() takes this same lock after setting the flag, so
            // a child published here is still killed during teardown, and a
            // flag already set here means we kill it ourselves and stay Stopped.
            if self.shutting_down.load(Ordering::Acquire) {
                drop(state);
                let _ = child.kill();
                return MagpieWebStatus::stopped();
            }
            state.generation = state.generation.wrapping_add(1);
            state.child = Some(child);
            state.status = MagpieWebStatus {
                state: MagpieWebState::Starting,
                source: "bundled".to_string(),
                url: None,
                pid: Some(pid),
                last_error: None,
            };
            emit_status(&self.app, &state.status);
            state.generation
        };

        self.spawn_event_drain(receiver, generation);
        let deadline = tokio::time::Instant::now() + MAGPIE_READY_TIMEOUT;
        loop {
            {
                let state = lock(&self.state);
                if state.generation != generation {
                    return state.status.clone();
                }
                if state.status.state == MagpieWebState::Running {
                    return state.status.clone();
                }
                if matches!(
                    state.status.state,
                    MagpieWebState::Failed | MagpieWebState::Unavailable
                ) {
                    return state.status.clone();
                }
            }
            if tokio::time::Instant::now() >= deadline {
                let mut state = lock(&self.state);
                if state.generation == generation && state.status.state == MagpieWebState::Starting
                {
                    state.status.state = MagpieWebState::Failed;
                    state.status.last_error = Some(
                        "Magpie CLI did not expose its management page before the startup timeout"
                            .to_string(),
                    );
                    emit_status(&self.app, &state.status);
                }
                return state.status.clone();
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    }

    pub fn shutdown(&self) {
        // ensure_web() re-checks this flag under the state lock right before it
        // publishes a spawned child, so a start racing teardown kills its child
        // and returns Stopped instead of flipping back to Starting.
        self.shutting_down.store(true, Ordering::Release);
        let child = {
            let mut state = lock(&self.state);
            state.generation = state.generation.wrapping_add(1);
            state.child.take()
        };
        if let Some(child) = child {
            let _ = child.kill();
        }
        let mut state = lock(&self.state);
        state.status = MagpieWebStatus::stopped();
        emit_status(&self.app, &state.status);
    }

    fn running_url(&self) -> Option<String> {
        let state = lock(&self.state);
        state
            .status
            .url
            .clone()
            .filter(|url| url.starts_with(MAGPIE_WEB_ORIGIN))
    }

    fn spawn_event_drain(
        &self,
        receiver: tauri::async_runtime::Receiver<CommandEvent>,
        generation: u64,
    ) {
        let app = self.app.clone();
        let state = Arc::clone(&self.state);
        tauri::async_runtime::spawn(async move {
            let mut receiver = receiver;
            while let Some(event) = receiver.recv().await {
                match event {
                    CommandEvent::Stdout(bytes) | CommandEvent::Stderr(bytes) => {
                        if let Some(url) = extract_management_url(&String::from_utf8_lossy(&bytes))
                        {
                            let mut state = lock(&state);
                            if state.generation == generation {
                                state.status.state = MagpieWebState::Running;
                                state.status.url = Some(url);
                                state.status.last_error = None;
                                emit_status(&app, &state.status);
                            }
                        }
                    }
                    CommandEvent::Terminated(payload) => {
                        // Our wrapper process exited. A URL it printed may still
                        // be served by another process (an "existing" server),
                        // but only a probe can prove that — otherwise we would
                        // advertise a dead address until the next desktop start.
                        let url = {
                            let mut guard = lock(&state);
                            if guard.generation != generation {
                                break;
                            }
                            guard.child = None;
                            guard.status.url.clone()
                        };
                        if let Some(url) = url {
                            let alive = magpie_web_is_alive(&url).await;
                            let mut guard = lock(&state);
                            if guard.generation == generation
                                && guard.status.url.as_deref() == Some(url.as_str())
                            {
                                if alive {
                                    guard.status.state = MagpieWebState::Running;
                                    guard.status.source = "existing".to_string();
                                } else {
                                    guard.status = MagpieWebStatus::stopped();
                                    guard.status.last_error = Some(format!(
                                        "Magpie management page is unreachable after exit: {payload:?}"
                                    ));
                                }
                                emit_status(&app, &guard.status);
                            }
                        } else {
                            let mut guard = lock(&state);
                            if guard.generation == generation {
                                guard.status.state = MagpieWebState::Failed;
                                guard.status.last_error = Some(format!(
                                    "Magpie CLI exited before exposing its page: {payload:?}"
                                ));
                                emit_status(&app, &guard.status);
                            }
                        }
                        break;
                    }
                    CommandEvent::Error(error) => {
                        let mut state = lock(&state);
                        if state.generation == generation {
                            state.child = None;
                            state.status.state = MagpieWebState::Failed;
                            state.status.last_error = Some(format!("Magpie CLI error: {error}"));
                            emit_status(&app, &state.status);
                        }
                        break;
                    }
                    _ => {}
                }
            }
        });
    }
}

/// A cached management URL is only trustworthy while the loopback server still
/// answers. Use a short timeout so a dead address is detected without hanging
/// the UI, and accept any non-5xx response as proof the server is alive.
async fn magpie_web_is_alive(url: &str) -> bool {
    const PROBE_TIMEOUT: Duration = Duration::from_secs(2);

    let client = match reqwest::Client::builder()
        .timeout(PROBE_TIMEOUT)
        .build()
    {
        Ok(client) => client,
        Err(_) => return false,
    };
    match client.get(url).send().await {
        Ok(response) => probe_status_is_alive(response.status().as_u16()),
        Err(_) => false,
    }
}

/// A live Magpie management page responds with a non-error status. 5xx means
/// the listener is up but broken; anything below 500 proves it is serving.
fn probe_status_is_alive(status: u16) -> bool {
    (200..500).contains(&status)
}

fn extract_management_url(output: &str) -> Option<String> {
    let start = output.find(MAGPIE_WEB_ORIGIN)?;
    let tail = &output[start..];
    let end = tail
        .find(|ch: char| ch.is_whitespace() || matches!(ch, '\"' | '\'' | ')' | ']' | '`'))
        .unwrap_or(tail.len());
    let url = tail[..end].trim_end_matches(['.', ',', ';']);
    (url.starts_with(MAGPIE_WEB_ORIGIN) && url.len() <= 512).then(|| url.to_string())
}

fn emit_status<R: Runtime>(app: &AppHandle<R>, status: &MagpieWebStatus) {
    let _ = app.emit("magpie://status", status);
}

fn lock<T>(state: &Mutex<T>) -> MutexGuard<'_, T> {
    state.lock().unwrap_or_else(|error| error.into_inner())
}

#[cfg(test)]
mod tests {
    use super::{extract_management_url, probe_status_is_alive};

    #[test]
    fn extracts_keyed_management_link_from_cli_output() {
        assert_eq!(
            extract_management_url("● magpie web on http://127.0.0.1:3430/?k=abc_123\n"),
            Some("http://127.0.0.1:3430/?k=abc_123".to_string())
        );
    }

    #[test]
    fn rejects_unrelated_local_links() {
        assert_eq!(extract_management_url("http://127.0.0.1:7474/a/"), None);
    }

    #[test]
    fn probe_accepts_success_and_redirect_statuses() {
        assert!(probe_status_is_alive(200));
        assert!(probe_status_is_alive(302));
        assert!(probe_status_is_alive(404));
    }

    #[test]
    fn probe_rejects_server_errors() {
        assert!(!probe_status_is_alive(500));
        assert!(!probe_status_is_alive(503));
    }
}
