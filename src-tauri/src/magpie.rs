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
            let mut state = lock(&self.state);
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
            return state.status.clone();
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
                        let mut state = lock(&state);
                        if state.generation == generation {
                            state.child = None;
                            if state.status.url.is_some() {
                                state.status.state = MagpieWebState::Running;
                                state.status.source = "existing".to_string();
                            } else {
                                state.status.state = MagpieWebState::Failed;
                                state.status.last_error = Some(format!(
                                    "Magpie CLI exited before exposing its page: {payload:?}"
                                ));
                            }
                            emit_status(&app, &state.status);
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
    use super::extract_management_url;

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
}
