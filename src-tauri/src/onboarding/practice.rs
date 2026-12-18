//! A single ephemeral, main-window-only practice session. No configuration or account API.
use guidekit::runtime::{Binding, Course, Event, Input, Runtime};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    sync::Mutex,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::{State, WebviewWindow};

const COURSE: &str = include_str!("../../../config/wecom-practice.json");
type Result<T> = std::result::Result<T, String>;

#[derive(Default)]
pub struct Practice(Mutex<Option<Attempt>>);

struct Attempt {
    runtime: Runtime,
    started: Instant,
    epoch: u64,
    pending: Option<Binding>,
    receipt: Option<Binding>,
    configured: bool,
}

impl Attempt {
    fn start() -> Result<Self> {
        let epoch = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|_| "invalid_clock")?
            .as_millis() as u64;
        let course: Course = serde_json::from_str(COURSE).map_err(|_| "invalid_course")?;
        Ok(Self {
            runtime: Runtime::start(course, uuid::Uuid::new_v4().to_string(), epoch)?,
            started: Instant::now(),
            epoch,
            pending: None,
            receipt: None,
            configured: false,
        })
    }

    fn now(&self) -> u64 {
        self.epoch + self.started.elapsed().as_millis() as u64
    }

    fn sync(&mut self, id: &str) -> Result<Binding> {
        if self.runtime.binding().session_id != id {
            return Err("stale_session".into());
        }
        self.runtime.tick(self.now())?;
        let binding = self.runtime.binding();
        if self.pending.as_ref() != Some(&binding) {
            self.pending = None;
            self.receipt = None;
        }
        if binding.step_id == "open" && self.runtime.state()["status"] == "expired" {
            self.configured = false;
        }
        Ok(binding)
    }

    fn apply(&mut self, event: Event) -> Result<()> {
        let current = self.sync(&event.binding.session_id)?;
        if current != event.binding {
            return Err("stale_or_unbound".into());
        }
        let verify = matches!(event.input, Input::Request {});
        let configure = matches!(event.input, Input::Fact { value: true, .. })
            && current.step_id == "configured";
        let reset = matches!(event.input, Input::Replay {} | Input::Cancel {});
        if matches!(event.input, Input::Success {}) && self.receipt.as_ref() != Some(&current) {
            return Err("missing_receipt".into());
        }
        // A paused verification must first be interrupted by the SDK, never resumed as proof.
        if matches!(event.input, Input::Pause {}) && self.runtime.state()["status"] == "verifying" {
            return Err("interrupt_first".into());
        }
        self.runtime.apply(self.now(), event)?;
        self.receipt = None;
        self.pending = verify.then(|| self.runtime.binding());
        if configure {
            self.configured = true;
        }
        if reset {
            self.configured = false;
        }
        Ok(())
    }
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
pub enum PracticeCommand {
    Start {},
    State { session_id: String },
    Event { event: Event },
    Close { session_id: String },
}

impl Practice {
    fn with<T>(&self, f: impl FnOnce(&mut Attempt) -> Result<T>) -> Result<T> {
        let mut slot = self.0.lock().map_err(|_| "practice_unavailable")?;
        f(slot.as_mut().ok_or("no_session")?)
    }

    pub(crate) fn reset(&self) {
        if let Ok(mut slot) = self.0.lock() {
            *slot = None;
        }
    }

    fn command(&self, command: PracticeCommand) -> Result<Value> {
        use PracticeCommand::*;
        match command {
            Start {} => {
                let mut slot = self.0.lock().map_err(|_| "practice_unavailable")?;
                if slot.is_some() {
                    return Err("already_started".into());
                }
                let attempt = Attempt::start()?;
                let state = attempt.runtime.state();
                *slot = Some(attempt);
                Ok(state)
            }
            State { session_id } => self.with(|a| {
                a.sync(&session_id)?;
                Ok(a.runtime.state())
            }),
            Event { event } => self.with(|a| {
                a.apply(event)?;
                Ok(a.runtime.state())
            }),
            Close { session_id } => {
                let mut slot = self.0.lock().map_err(|_| "practice_unavailable")?;
                if slot
                    .as_ref()
                    .is_some_and(|a| a.runtime.binding().session_id == session_id)
                {
                    *slot = None;
                }
                Ok(Value::Null)
            }
        }
    }
}

fn main_only<R: tauri::Runtime>(window: &WebviewWindow<R>) -> Result<()> {
    if window.label() == "main" {
        Ok(())
    } else {
        Err("wrong_window".into())
    }
}

#[tauri::command]
pub fn practice_command<R: tauri::Runtime>(
    window: WebviewWindow<R>,
    practice: State<'_, Practice>,
    command: PracticeCommand,
) -> Result<Value> {
    main_only(&window)?;
    practice.command(command)
}

// The simulated subscriber has its own reply channel. A configured mock is necessary
// but cannot complete the exercise until this specific request receives a receipt.
async fn subscribe(practice: &Practice, binding: Binding, simulate_failure: bool) -> Result<Value> {
    let request = practice.with(|a| {
        let current = a.sync(&binding.session_id)?;
        if current != binding
            || a.pending.as_ref() != Some(&current)
            || a.receipt.is_some()
            || !a.configured
        {
            return Err("no_pending_check".into());
        }
        a.pending = None;
        Ok(current)
    })?;
    let (tx, rx) = tokio::sync::oneshot::channel();
    let sent = request.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(180)).await;
        let _ = tx.send((sent, !simulate_failure));
    });
    let (reply, ok) = tokio::time::timeout(Duration::from_secs(2), rx)
        .await
        .map_err(|_| "timeout")?
        .map_err(|_| "interrupted")?;
    practice.with(|a| {
        if reply != request
            || a.sync(&request.session_id)? != request
            || a.runtime.state()["status"] != "verifying"
        {
            return Err("stale_receipt".into());
        }
        if ok {
            a.pending = Some(request.clone());
            a.receipt = Some(request);
        }
        Ok(json!({"binding":reply,"ok":ok}))
    })
}

#[tauri::command]
pub async fn practice_subscribe<R: tauri::Runtime>(
    window: WebviewWindow<R>,
    practice: State<'_, Practice>,
    binding: Binding,
    simulate_failure: bool,
) -> Result<Value> {
    main_only(&window)?;
    subscribe(&practice, binding, simulate_failure).await
}
