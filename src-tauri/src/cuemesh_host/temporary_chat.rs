//! A bounded, in-memory conversation owned by the trusted local desktop.
//! It never allocates a persistent session, run, handoff or activity record.
mod protocol;
#[cfg(test)]
mod tests;

use super::desktop_engines::PolicyProgram;
use cuemesh_server::AppState;
use protocol::Room;
use serde::Deserialize;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use uuid::Uuid;

type Result<T> = std::result::Result<T, &'static str>;
const IDLE: Duration = Duration::from_secs(15 * 60);
const MAX_TURNS: u32 = 32;

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase", deny_unknown_fields)]
pub(crate) enum Request {
    Available {
        agent: String,
    },
    Open {
        key: String,
        agent: String,
        model: String,
    },
    Send {
        key: String,
        sequence: u32,
        text: String,
    },
    Close {
        key: String,
    },
}

struct Slot {
    key: Uuid,
    room: Option<Arc<Room>>,
    busy: bool,
    last: Instant,
    next: u32,
}

pub(super) struct Host {
    programs: Vec<(String, PathBuf)>,
    instance: String,
    active: Mutex<Option<Slot>>,
}

fn key(raw: &str) -> Result<Uuid> {
    let value = Uuid::parse_str(raw).map_err(|_| "invalid")?;
    if value.get_version_num() != 4 || value.to_string() != raw {
        return Err("invalid");
    }
    Ok(value)
}

fn current(origin: &str) -> Option<Arc<Host>> {
    let guard = super::creds_slot().lock().ok()?;
    let owner = guard.as_ref()?;
    if owner.lan_enabled
        || owner.bearer_token.is_some()
        || origin != format!("http://127.0.0.1:{}", owner.port)
    {
        return None;
    }
    owner.temporary.clone()
}

/// A WebView navigation or hiding to tray can bypass a component's unmount.
pub(crate) fn retire_window() {
    let host = super::creds_slot()
        .lock()
        .ok()
        .and_then(|guard| guard.as_ref().and_then(|entry| entry.temporary.clone()));
    if let Some(host) = host {
        host.retire();
    }
}

fn confirmed(data: &Value, agent: &str, model: &str) -> bool {
    if data["agent_id"] != agent
        || data["provider"] != "codex-app-server"
        || model.trim() != model
        || model.is_empty()
        || model.len() > 256
        || model.chars().any(char::is_control)
    {
        return false;
    }
    let Some(models) = data["models"].as_array().filter(|m| m.len() <= 512) else {
        return false;
    };
    let mut choices = models.iter().filter(|m| m["value"] == model);
    choices
        .next()
        .is_some_and(|item| item.get("disabled").is_none_or(|flag| flag == false))
        && choices.next().is_none()
}

async fn read_local(client: &reqwest::Client, url: String) -> Result<Value> {
    let mut response = client.get(url).send().await.map_err(|_| "unavailable")?;
    if !response.status().is_success() {
        return Err("unavailable");
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "unavailable")? {
        if bytes.len() + chunk.len() > 1024 * 1024 {
            return Err("unavailable");
        }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).map_err(|_| "unavailable")
}

impl Host {
    pub(super) fn attach(
        main: Option<usize>,
        state: &AppState,
        registered: &[PolicyProgram],
    ) -> Option<Arc<Self>> {
        if main.is_none() || state.mode != "local" || state.token.is_some() {
            return None;
        }
        // Only programs pinned by Desktop's manifest and executable enrollment are eligible.
        let programs: Vec<_> = registered
            .iter()
            .filter(|(id, provider, executable, script)| {
                *provider == "codex-app-server"
                    && executable.is_absolute()
                    && script.is_none()
                    && !id.is_empty()
                    && id.len() <= 128
                    && id
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
            })
            .map(|(id, _, path, _)| (id.clone(), path.clone()))
            .collect();
        if programs.is_empty() {
            return None;
        }
        Some(Arc::new(Self {
            programs,
            instance: state.instance_id.clone(),
            active: Mutex::new(None),
        }))
    }

    fn owns(self: &Arc<Self>, origin: &str) -> bool {
        current(origin).is_some_and(|host| Arc::ptr_eq(self, &host))
    }

    fn registered_program(&self, agent: &str) -> Result<&PathBuf> {
        let mut matches = self.programs.iter().filter(|(name, _)| name == agent);
        let (_, program) = matches.next().ok_or("unsupported")?;
        if matches.next().is_some() {
            return Err("unsupported");
        }
        Ok(program)
    }

    async fn program(&self, origin: &str, agent: &str, model: &str) -> Result<PathBuf> {
        let program = self.registered_program(agent)?;
        let client = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(20))
            .build()
            .map_err(|_| "unavailable")?;
        let daemon = read_local(&client, format!("{origin}/api/v1/daemon/status")).await?;
        if daemon["instance_id"] != self.instance || daemon["pid"] != std::process::id() {
            return Err("expired");
        }
        let catalog = read_local(
            &client,
            format!("{origin}/api/v1/agents/{agent}/model-catalog"),
        )
        .await?;
        if !confirmed(&catalog, agent, model) {
            return Err("model");
        }
        Ok(program.clone())
    }

    fn reserve(&self, owner: Uuid) -> Result<()> {
        let mut slot = self.active.lock().map_err(|_| "unavailable")?;
        if slot.is_some() {
            return Err("busy");
        }
        *slot = Some(Slot {
            key: owner,
            room: None,
            busy: true,
            last: Instant::now(),
            next: 1,
        });
        Ok(())
    }

    fn close(&self, key: Option<Uuid>) {
        let removed = self.active.lock().ok().and_then(|mut slot| {
            if slot
                .as_ref()
                .is_some_and(|s| key.is_none_or(|k| s.key == k))
            {
                slot.take()
            } else {
                None
            }
        });
        if let Some(room) = removed.and_then(|slot| slot.room) {
            room.stop();
        }
    }

    pub(super) fn retire(&self) {
        self.close(None);
    }

    fn with_slot<T>(&self, owner: Uuid, action: impl FnOnce(&mut Slot) -> Result<T>) -> Result<T> {
        let mut guard = self.active.lock().map_err(|_| "unavailable")?;
        let slot = guard
            .as_mut()
            .filter(|s| s.key == owner && s.last.elapsed() < IDLE)
            .ok_or("expired")?;
        action(slot)
    }

    async fn open(
        self: &Arc<Self>,
        origin: &str,
        owner: Uuid,
        agent: String,
        model: String,
    ) -> Result<Value> {
        let program = self.program(origin, &agent, &model).await?;
        if !self.owns(origin) {
            return Err("expired");
        }
        self.with_slot(owner, |_| Ok(()))?;
        let selected = model.clone();
        let room = tokio::task::spawn_blocking(move || Room::start(&program, &selected))
            .await
            .map_err(|_| "unavailable")??;
        if !self.owns(origin) {
            return Err("expired");
        }
        self.with_slot(owner, |slot| {
            slot.room = Some(Arc::new(room));
            slot.busy = false;
            slot.last = Instant::now();
            Ok(json!({"action":"open","agent":agent,"model":model,"memory":false,"history":false,"tools":false}))
        })
    }

    async fn send(
        self: &Arc<Self>,
        origin: &str,
        owner: Uuid,
        sequence: u32,
        text: String,
    ) -> Result<Value> {
        if text.trim().is_empty() || text.len() > 32 * 1024 {
            return Err("invalid");
        }
        let room = self.with_slot(owner, |slot| {
            if slot.busy || slot.next != sequence || sequence > MAX_TURNS {
                return Err("sequence");
            }
            let room = slot.room.clone().ok_or("expired")?;
            slot.busy = true;
            slot.last = Instant::now();
            slot.next += 1;
            Ok(room)
        })?;
        let active = Arc::clone(self);
        let current_origin = origin.to_owned();
        let result = tokio::task::spawn_blocking(move || {
            if !active.owns(&current_origin) {
                return Err("expired");
            }
            active.with_slot(owner, |_| Ok(()))?;
            room.reply(text)
        })
        .await
        .map_err(|_| "delivery")
        .and_then(|response| response);
        if result.is_err() || !self.owns(origin) {
            self.close(Some(owner));
            return Err(result.err().unwrap_or("expired"));
        }
        let reply = result?;
        self.with_slot(owner, |slot| {
            slot.busy = false;
            slot.last = Instant::now();
            Ok(json!({"action":"send","sequence":sequence,"text":reply}))
        })
    }

    fn expire(self: &Arc<Self>, owner: Uuid) {
        let weak = Arc::downgrade(self);
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(10)).await;
                let Some(host) = weak.upgrade() else {
                    return;
                };
                let expired = host.active.lock().ok().and_then(|lock| {
                    lock.as_ref().filter(|s| s.key == owner).map(|s| {
                        s.last.elapsed() >= IDLE
                            || (s.busy && s.last.elapsed() >= Duration::from_secs(140))
                    })
                });
                match expired {
                    Some(false) => continue,
                    Some(true) => host.close(Some(owner)),
                    None => {}
                }
                return;
            }
        });
    }
}

#[tauri::command]
pub(crate) async fn temporary_chat(
    webview: tauri::Webview,
    origin: String,
    request: Request,
) -> Result<Value> {
    if !crate::workbench_bridge::trusted_main_webview(&webview) {
        return Err("unavailable");
    }
    let host = current(&origin).ok_or("unavailable")?;
    match request {
        // Opening the menu must not start a process or allocate a thread.
        Request::Available { agent } => {
            let enrolled = host.registered_program(&agent).is_ok() && host.owns(&origin);
            Ok(json!({"action":"available","agent":agent,"enrolled":enrolled}))
        }
        Request::Open {
            key: id,
            agent,
            model,
        } => {
            let owner = key(&id)?;
            host.reserve(owner)?;
            host.expire(owner);
            let result = host.open(&origin, owner, agent, model).await;
            if result.is_err() {
                host.close(Some(owner));
            }
            result
        }
        Request::Send {
            key: id,
            sequence,
            text,
        } => host.send(&origin, key(&id)?, sequence, text).await,
        Request::Close { key: id } => {
            let owner = key(&id)?;
            tokio::task::spawn_blocking(move || host.close(Some(owner)))
                .await
                .map_err(|_| "unavailable")?;
            Ok(json!({"action":"close"}))
        }
    }
}
