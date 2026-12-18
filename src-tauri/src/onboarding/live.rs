//! Progress belongs to GuideKit. Only trusted native operations can submit events.
#[cfg(windows)]
#[path = "native_coach/mod.rs"]
pub mod native_coach;
use super::{
    bound_channels, coach,
    native_surface::{
        self, DccCuaSurfaceAdapter, GuideTarget, NativeTarget, Navigation, Placement,
    },
};
use guidekit::runtime::{Binding, Course, Event, Input, Runtime};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::{Instant, SystemTime, UNIX_EPOCH},
};
use tauri::{Emitter, Manager, State, WebviewWindow};

const COURSE: &str = include_str!("../../../config/wecom-live.json");
static DIRECT_CONSUMED: AtomicBool = AtomicBool::new(false);
static RESUME: Mutex<Option<Attempt>> = Mutex::new(None);
pub(crate) fn resume_pending() -> bool {
    RESUME.lock().is_ok_and(|a| a.is_some())
}

fn direct_target(target: &NativeTarget, expected: &str, used: &AtomicBool) -> bool {
    target.pid != 0
        && target.hwnd != 0
        && expected == format!("{}:{}:{}", target.runtime, target.pid, target.hwnd)
        && !used.swap(true, Ordering::AcqRel)
}
const SURFACE: DccCuaSurfaceAdapter = DccCuaSurfaceAdapter {
    executable: "WXWork.exe",
    install_relative: "WXWork/WXWork.exe",
    class: "WeWorkWindow",
    label: "企业微信",
    navigation_profile: Some("wecom_workbench_robot"),
    targets: &[
        GuideTarget {
            name: "工作台",
            roles: &[
                "button",
                "tab_item",
                "list_item",
                "menu_item",
                "tree_item",
                "hyperlink",
            ],
        },
        GuideTarget {
            name: "智能机器人",
            roles: &[
                "button",
                "tab_item",
                "list_item",
                "menu_item",
                "tree_item",
                "hyperlink",
            ],
        },
    ],
};
use coach::LABEL as COACH;
type Result<T> = std::result::Result<T, &'static str>;

struct Attempt {
    target: Option<NativeTarget>,
    cancelled: Arc<AtomicBool>,
    runtime: Runtime,
    started: Instant,
    epoch: u64,
    opening: bool,
    direct: bool,
    #[cfg(windows)]
    auto_guard: Option<std::os::windows::io::OwnedHandle>,
    armed: bool,
    sealed: bool,
    cleanup_failed: bool,
    job: Option<CoachJob>,
    hint: Option<Value>,
    mark: Option<coach::Mark>,
    visible_frame: Option<Placement>,
    arrival: Option<Binding>,
    placement: Option<Placement>,
    channel: Option<bound_channels::Challenge>,
    cancel: Option<tokio::sync::oneshot::Sender<()>>,
}

impl Drop for Attempt {
    fn drop(&mut self) {
        self.cancelled.store(true, Ordering::Release)
    }
}

impl Attempt {
    fn new(target: Option<NativeTarget>) -> Result<Self> {
        let epoch = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|_| "clock")?
            .as_millis() as u64;
        let mut course: Course = serde_json::from_str(COURSE).map_err(|_| "course")?;
        if target.is_none() {
            course.id = "dcc-buddy.wecom.check".to_string();
            course.steps.retain(|s| s.id == "subscribe");
        }
        let runtime = Runtime::start(course, uuid::Uuid::new_v4().to_string(), epoch)?;
        Ok(Self {
            target,
            cancelled: Arc::new(AtomicBool::new(false)),
            runtime,
            started: Instant::now(),
            epoch,
            opening: false,
            direct: false,
            #[cfg(windows)]
            auto_guard: None,
            armed: false,
            sealed: false,
            cleanup_failed: false,
            job: None,
            hint: None,
            mark: None,
            visible_frame: None,
            arrival: None,
            placement: None,
            channel: None,
            cancel: None,
        })
    }
    fn now(&self) -> u64 {
        self.epoch + self.started.elapsed().as_millis() as u64
    }
    fn snapshot(&self) -> Value {
        json!({"protocol":"guide-channel-heartbeat-v1","target":self.target,"state":self.runtime.state()})
    }
    fn step(&mut self, input: Input) -> Result<()> {
        self.runtime.apply(
            self.now(),
            Event {
                binding: self.runtime.binding(),
                input,
            },
        )
    }
    fn require(&mut self, expected: &Binding) -> Result<()> {
        self.runtime.tick(self.now())?;
        if &self.runtime.binding() != expected {
            return Err("changed");
        }
        Ok(())
    }
    fn arrived(&mut self) -> Result<()> {
        self.step(Input::Start {
            target: "workbench".into(),
        })?;
        self.step(Input::Enter {})?;
        self.arrival = Some(self.runtime.binding());
        Ok(())
    }
    fn confirm(&mut self, binding: &Binding) -> Result<()> {
        self.require(binding)?;
        if !matches!(binding.step_id.as_str(), "workspace" | "bot") {
            return Err("changed");
        }
        self.step(Input::Fact {
            name: binding.step_id.clone(),
            value: true,
        })
    }
    fn returned(&mut self) -> Result<()> {
        self.step(Input::Checkpoint {})?;
        #[cfg(windows)]
        {
            self.auto_guard = None;
        }
        self.step(Input::Return {
            target: "client".into(),
        })?;
        self.step(Input::Enter {})
    }
}

#[derive(Default)]
pub struct LiveGuide(Mutex<Option<Attempt>>);
impl LiveGuide {
    pub fn coach_closed(&self) {
        if let Ok(mut slot) = self.0.lock() {
            if let Some(attempt) = slot.as_ref() {
                if matches!(
                    attempt.runtime.binding().step_id.as_str(),
                    "workspace" | "bot"
                ) {
                    *slot = None;
                }
            }
        }
    }

    pub fn reset(&self) {
        if let Ok(mut slot) = self.0.lock() {
            *slot = None
        }
    }
    fn with<T>(&self, expected: &Binding, op: impl FnOnce(&mut Attempt) -> Result<T>) -> Result<T> {
        let mut slot = self.0.lock().map_err(|_| "busy")?;
        let attempt = slot.as_mut().ok_or("changed")?;
        attempt.require(expected)?;
        op(attempt)
    }
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
pub enum Command {
    #[cfg(all(windows, debug_assertions))]
    Fixture {},
    Prepare {},
    Launch {},
    Existing {},
    Open {
        binding: Binding,
        locale: String,
        #[serde(default)]
        automatic: bool,
        #[serde(default)]
        from_workbench: bool,
    },
    Return {
        binding: Binding,
    },
    Close {
        session_id: String,
    },
}

struct CoachJob {
    cancel: Arc<AtomicBool>,
    stopped: Option<tokio::sync::oneshot::Receiver<Result<()>>>,
}

impl Drop for CoachJob {
    fn drop(&mut self) {
        self.cancel.store(true, Ordering::Release);
    }
}

impl CoachJob {
    async fn stop(mut self) -> Result<()> {
        self.cancel.store(true, Ordering::Release);
        self.stopped
            .take()
            .ok_or("cleanup")?
            .await
            .map_err(|_| "cleanup")?
    }
}

fn hint(state: Value, side: &str, mode: &str) -> Value {
    json!({"state":state,"side":side,"mode":mode})
}

fn publish<R: tauri::Runtime>(
    window: &WebviewWindow<R>,
    binding: &Binding,
    reply: Value,
) -> Result<()> {
    window.state::<LiveGuide>().with(binding, |a| {
        a.hint = Some(reply.clone());
        Ok(())
    })?;
    window
        .emit_to(COACH, "guide-coach-state", reply)
        .map_err(|_| "coach")
}

struct Route {
    target: NativeTarget,
    placement: Placement,
    binding: Binding,
    state: Value,
    stop: Arc<AtomicBool>,
    automatic: bool,
}

impl Route {
    async fn run<R: tauri::Runtime>(self, window: &WebviewWindow<R>) -> Result<()> {
        let Self {
            target,
            placement,
            mut binding,
            mut state,
            stop,
            automatic,
        } = self;
        let placement = if placement.generation.is_none() && !native_surface::local_host(&target) {
            native_surface::authoritative(&SURFACE, &target, placement).await?
        } else {
            placement
        };
        let mut mode = "window";
        let mut anchor = None;
        if automatic {
            let outcome = native_surface::navigate(&SURFACE, &target, &stop, |index, rect| {
                if stop.load(Ordering::Acquire) {
                    return Err("changed");
                }
                if index == 1 {
                    // The profile refuses navigation when both labels were already visible.
                    // A unique second label after the first dispatch proves a transition.
                    (binding, state) = window.state::<LiveGuide>().with(&binding, |a| {
                        a.confirm(&binding)?;
                        Ok((a.runtime.binding(), a.runtime.state()))
                    })?;
                }
                crate::startup_milestone("guide exact reference");
                let (side, offset) = coach::place(window, placement, Some(rect))?;
                let mut reply = hint(state.clone(), side, "navigating");
                reply["offset"] = json!(offset);
                publish(window, &binding, reply)
            })
            .await;
            let outcome = match outcome {
                Ok(result) => result,
                Err("grantTimeout") => Navigation::Manual(0),
                Err(error) => return Err(error),
            };
            match outcome {
                Navigation::Dispatched | Navigation::Uncertain(1) => {
                    crate::startup_milestone(if matches!(outcome, Navigation::Dispatched) {
                        "guide navigation delivered"
                    } else {
                        "guide navigation uncertain"
                    });
                    if stop.load(Ordering::Acquire) {
                        return Ok(());
                    }
                    // After a possible final click, only native ownership remains.
                    // No label lookup or metadata polling may enter the private page.
                    window.state::<LiveGuide>().with(&binding, |a| {
                        a.sealed = true;
                        Ok(())
                    })?;
                    let status = if outcome == Navigation::Dispatched {
                        "dispatched"
                    } else {
                        "uncertain"
                    };
                    return publish(window, &binding, hint(state, "window", status));
                }
                Navigation::Hint(0, rect) => anchor = Some(rect),
                Navigation::Hint(1, rect) => {
                    // Index one exists only after the first successful dispatch.
                    // Keep the bot step pending for explicit human confirmation.
                    (binding, state) = window.state::<LiveGuide>().with(&binding, |a| {
                        a.confirm(&binding)?;
                        Ok((a.runtime.binding(), a.runtime.state()))
                    })?;
                    anchor = Some(rect);
                }
                Navigation::Manual(1) if binding.step_id == "bot" => mode = "manual",
                Navigation::Manual(1) => mode = "dispatched",
                Navigation::Uncertain(0) => mode = "uncertain",
                _ => mode = "manual",
            }
        } else if target.guide_target && !native_surface::local_host(&target) {
            let index = usize::from(binding.step_id == "bot");
            anchor = match native_surface::locate(&SURFACE, &target, index).await {
                Ok(rect) => rect,
                Err("grantTimeout") => {
                    mode = "manual";
                    None
                }
                Err(error) => return Err(error),
            };
        }
        if stop.load(Ordering::Acquire) {
            return Ok(());
        }
        // A follow grant only permits window metadata. Any foreground loss or
        // geometry change invalidates the exact-label arrow until user refresh.
        crate::startup_milestone(if anchor.is_some() {
            "guide anchor received"
        } else {
            "guide manual fallback"
        });
        let mut previous = Some(placement);
        let mut last_mark = None;
        let mut first = true;
        let mut failure = None;
        let result = native_surface::follow(&SURFACE, &target, placement, &stop, |current| {
            let mark = window.state::<LiveGuide>().with(&binding, |a| {
                a.visible_frame = current;
                if let Some(frame) = current {
                    a.placement = Some(frame)
                }
                if a.mark
                    .is_some_and(|m| current.and_then(|p| m.resolve(p)).is_none())
                {
                    a.mark = None;
                }
                Ok(a.mark)
            });
            let Ok(mark) = mark else {
                failure = Some("changed");
                return false;
            };
            if !first && current == previous && mark == last_mark {
                return true;
            }
            last_mark = mark;
            let changed = previous.map(|p| (p.x, p.y, p.width, p.height, p.scale))
                != current.map(|p| (p.x, p.y, p.width, p.height, p.scale));
            if changed {
                anchor = None
            }
            previous = current;
            first = false;
            let mut apply = || -> Result<()> {
                let Some(p) = current else {
                    window.hide().map_err(|_| "coach")?;
                    return publish(window, &binding, hint(state.clone(), "window", mode));
                };
                // The fixture's own fixed layout supplies a display-only synthetic
                // target. It is never made into a provider reference or an input.
                if native_surface::local_host(&target) {
                    let cx = p.x
                        + if binding.step_id == "bot" {
                            p.width * 4 / 5
                        } else {
                            p.width / 5
                        };
                    let w = (128. * p.scale) as i32;
                    let h = (48. * p.scale) as i32;
                    anchor = Some(native_surface::Rect {
                        x: cx - w / 2,
                        y: p.y + (p.height - h) / 2,
                        width: w,
                        height: h,
                    });
                }
                let marked = mark.and_then(|m| m.resolve(p));
                let (side, offset) = coach::place(window, p, marked.or(anchor))?;
                let mut reply = hint(
                    state.clone(),
                    side,
                    if side == "window" { mode } else { "anchor" },
                );
                reply["offset"] = json!(offset);
                reply["marked"] = json!(marked.is_some());
                publish(window, &binding, reply)?;
                if changed {
                    window.show().map_err(|_| "coach")?
                }
                Ok(())
            };
            failure = apply().err();
            failure.is_none()
        })
        .await;
        result.and(failure.map_or(Ok(()), Err))
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Pin {
    binding: Binding,
    x: i32,
    y: i32,
}

#[tauri::command]
pub async fn guide_coach_done<R: tauri::Runtime>(
    window: WebviewWindow<R>,
    guide: State<'_, LiveGuide>,
    binding: Option<Binding>,
    refresh: bool,
    exit: Option<bool>,
    pin: Option<Pin>,
) -> Result<Value> {
    if window.label() != COACH {
        return Err("wrong_window");
    }
    if let Some(pin) = pin {
        if binding.is_some() || refresh || exit.is_some() {
            return Err("changed");
        }
        // These are the coordinates of our own WebView's captured drag end.
        // No hook, cursor read, external screen capture or injected click.
        let origin = window.inner_position().map_err(|_| "coach")?;
        let scale = window.scale_factor().map_err(|_| "coach")?;
        let x = origin
            .x
            .checked_add((pin.x as f64 * scale).round() as i32)
            .ok_or("outside")?;
        let y = origin
            .y
            .checked_add((pin.y as f64 * scale).round() as i32)
            .ok_or("outside")?;
        return guide.with(&pin.binding, |a| {
            if a.opening
                || a.sealed
                || a.job.is_none()
                || !matches!(
                    a.hint.as_ref().and_then(|h| h["mode"].as_str()),
                    Some("manual" | "window" | "anchor")
                )
            {
                return Err("changed");
            }
            a.mark = Some(coach::Mark::new(a.visible_frame.ok_or("changed")?, x, y)?);
            Ok(json!({"marked":true}))
        });
    }
    let (expected, previous) = {
        let mut slot = guide.0.lock().map_err(|_| "busy")?;
        let a = slot.as_mut().ok_or("changed")?;
        if exit != Some(true) {
            a.runtime.tick(a.now())?;
            if a.opening {
                return Err("busy");
            }
            if let Some(b) = &binding {
                a.require(b)?
            }
            if !refresh && binding.is_none() {
                if let Some(last) = &a.hint {
                    return Ok(last.clone());
                }
            }
            if a.sealed && binding.is_none() {
                return a.hint.clone().ok_or("changed");
            }
        }
        a.opening = true;
        (a.runtime.binding(), a.job.take())
    };
    // Never enter the private stage until the provider confirms release.
    let stopped = if let Some(job) = previous {
        job.stop().await
    } else {
        Ok(())
    };
    if exit == Some(true) {
        let mut slot = guide.0.lock().map_err(|_| "busy")?;
        if slot
            .as_ref()
            .is_some_and(|a| a.runtime.binding().session_id == expected.session_id)
        {
            *slot = None;
        }
        drop(slot);
        window.destroy().map_err(|_| "coach")?;
        stopped?;
        return Ok(json!({"closed":true}));
    }
    let (reply, task) = guide.with(&expected, |a| {
        a.opening = false;
        if stopped.is_err() {
            a.cleanup_failed = true
        }
        if a.cleanup_failed {
            return Err("cleanup");
        }
        if let Some(b) = binding {
            a.confirm(&b)?
        }
        a.mark = None;
        a.visible_frame = None;
        let state = a.runtime.state();
        if state["step"]["kind"] == "private" {
            // The stop receipt has already been checked. Drop the idle local
            // transport and all geometry before the user's private work.
            a.target = None;
            a.placement = None;
            a.hint = None;
            return Ok((json!({"closed":true}), None));
        }
        let step = a.runtime.binding();
        if !matches!(step.step_id.as_str(), "workspace" | "bot") {
            return Err("changed");
        }
        let target = a.target.clone().ok_or("changed")?;
        crate::startup_milestone("guide companion mounted");
        let automatic = std::mem::take(&mut a.armed) && !refresh && step.step_id == "workspace";
        let reply = hint(
            state.clone(),
            "window",
            if automatic { "navigating" } else { "window" },
        );
        let (tx, rx) = tokio::sync::oneshot::channel();
        let stop = Arc::new(AtomicBool::new(false));
        let route = Route {
            target,
            placement: a.placement.ok_or("changed")?,
            binding: step,
            state,
            stop: stop.clone(),
            automatic,
        };
        a.hint = Some(reply.clone());
        a.job = Some(CoachJob {
            cancel: stop,
            stopped: Some(rx),
        });
        Ok((reply, Some((route, tx))))
    })?;
    if let Some((route, tx)) = task {
        let stop = route.stop.clone();
        tauri::async_runtime::spawn(async move {
            let session = route.binding.session_id.clone();
            let result = route.run(&window).await;
            if let Err(code) = result {
                if !stop.load(Ordering::Acquire) {
                    let reason = match code {
                        "changed" | "cleanup" | "interrupted" | "grantTimeout" | "coach"
                        | "protocol" | "transport" | "denied" | "protection" | "grantFailed"
                        | "navigationRefused" | "guideRefused" | "navigationTimeout"
                        | "targetUnavailable" | "profileMismatch" => code,
                        _ => "tracking",
                    };
                    let _ = window.emit_to(
                        "main",
                        "guide-surface-status",
                        json!({"session_id":session,"code":reason}),
                    );
                    // Do not leave a stale arrow visible if even metadata is untrusted.
                    let _ = window.destroy();
                }
            }
            let _ = tx.send(result);
        });
    } else {
        window.destroy().map_err(|_| "coach")?;
    }
    Ok(reply)
}

pub(super) fn fixture_enabled() -> bool {
    cfg!(all(windows, debug_assertions))
        && super::preview()
        && std::env::var("DCC_BUDDY_GUIDE_FIXTURE").as_deref() == Ok("1")
}

// This isolated, debug-only fixture can only target its own native main
// window. The one-use gate lets the operator report the exact binding before
// any provider task starts. Neither the target nor an action comes from disk.
#[cfg(all(windows, debug_assertions))]
async fn attach_fixture<R: tauri::Runtime>(
    window: &WebviewWindow<R>,
    guide: &LiveGuide,
) -> Result<Value> {
    if !fixture_enabled() || window.label() != "main" {
        return Err("wrong_window");
    }
    let hwnd = window.hwnd().map_err(|_| "coach")?.0 as usize as u64;
    let target = native_surface::local_fixture(hwnd).await?;
    let gate = std::env::current_exe()
        .map_err(|_| "coach")?
        .with_file_name(format!("fixture-{}-{}.ready", target.pid, hwnd));
    crate::startup_milestone("guide fixture ready");
    let start = Instant::now();
    while !gate.is_file() {
        if start.elapsed().as_secs() >= 1200 {
            return Err("expired");
        }
        tokio::time::sleep(std::time::Duration::from_millis(350)).await;
    }
    if std::fs::read_to_string(&gate)
        .map_err(|_| "changed")?
        .trim()
        != format!("provider=dcc-cua runtime={}", target.runtime)
        || window.hwnd().map_err(|_| "changed")?.0 as usize as u64 != hwnd
    {
        return Err("changed");
    }
    std::fs::remove_file(&gate).map_err(|_| "changed")?;
    crate::startup_milestone("guide fixture approved");
    let mut attempt = Attempt::new(Some(target.clone()))?;
    let placement = native_surface::transfer(&SURFACE, &target, None, &attempt.cancelled).await?;
    attempt.arrived()?;
    attempt.placement = Some(placement);
    {
        let mut slot = guide.0.lock().map_err(|_| "busy")?;
        if slot.is_some() {
            return Err("busy");
        }
        *slot = Some(attempt)
    }
    coach::show(window, &target, placement, "zh-CN")?;
    Ok(Value::Null)
}

#[tauri::command]
pub async fn live_guide<R: tauri::Runtime>(
    window: WebviewWindow<R>,
    guide: State<'_, LiveGuide>,
    command: Command,
) -> Result<Value> {
    if window.label() != "main" {
        return Err("wrong_window");
    }
    match command {
        #[cfg(all(windows, debug_assertions))]
        Command::Fixture {} => {
            let answer = attach_fixture(&window, &guide).await;
            if answer.is_err() {
                crate::startup_milestone("guide fixture failed")
            }
            answer
        }
        Command::Prepare {} | Command::Launch {} | Command::Existing {} => {
            if matches!(command, Command::Prepare {}) {
                let mut pending = RESUME.lock().map_err(|_| "busy")?;
                if pending.is_some() {
                    let mut slot = guide.0.lock().map_err(|_| "busy")?;
                    if slot.is_some() {
                        return Err("busy");
                    }
                    let mut a = pending.take().ok_or("changed")?;
                    a.runtime.tick(a.now())?;
                    if a.runtime.binding().step_id != "subscribe" {
                        return Err("changed");
                    }
                    let snapshot = a.snapshot();
                    *slot = Some(a);
                    return Ok(snapshot);
                }
            }
            #[cfg(windows)]
            native_coach::diagnostics::start();
            crate::startup_milestone("guide binding requested");
            let target = if matches!(command, Command::Existing {}) {
                None
            } else if matches!(command, Command::Launch {}) {
                Some(native_surface::launch(&SURFACE, None).await?)
            } else {
                Some(native_surface::discover(&SURFACE).await?)
            };
            let mut slot = guide.0.lock().map_err(|_| "busy")?;
            if slot.is_some() {
                return Err("busy");
            }
            crate::startup_milestone("guide binding ready");
            let mut attempt = Attempt::new(target)?;
            let mut state = attempt.snapshot();
            if matches!(command, Command::Prepare {})
                && std::env::var("DCC_BUDDY_GUIDE_LIVE").as_deref() == Ok("1")
                && attempt.target.as_ref().is_some_and(|target| {
                    std::env::var("DCC_BUDDY_GUIDE_DIRECT")
                        .is_ok_and(|expected| direct_target(target, &expected, &DIRECT_CONSUMED))
                })
            {
                attempt.direct = true;
                state["direct"] = json!(true);
            } else if matches!(command, Command::Prepare {})
                && std::env::var_os("DCC_BUDDY_GUIDE_DIRECT").is_some()
                && !DIRECT_CONSUMED.swap(true, Ordering::AcqRel)
            {
                state["error"] = json!("changed");
            }
            *slot = Some(attempt);
            Ok(state)
        }
        Command::Close { session_id } => {
            let remove = {
                let mut slot = guide.0.lock().map_err(|_| "busy")?;
                let own = slot
                    .as_ref()
                    .is_some_and(|a| a.runtime.binding().session_id == session_id);
                if own {
                    slot.take()
                } else {
                    None
                }
            };
            if let Some(mut attempt) = remove {
                attempt.cancelled.store(true, Ordering::Release);
                coach::dismiss(&window);
                if let Some(job) = attempt.job.take() {
                    job.stop().await?
                }
            }
            Ok(Value::Null)
        }
        Command::Open {
            binding,
            locale,
            automatic,
            from_workbench,
        } => {
            let start = if from_workbench {
                native_surface::StartAt::Bot
            } else {
                native_surface::StartAt::Workspace
            };
            #[cfg(not(windows))]
            if from_workbench {
                return Err("profileMismatch");
            }
            let (target, cancelled, direct) = guide.with(&binding, |a| {
                if a.opening || binding.step_id != "open" {
                    return Err("busy");
                }
                let target = a.target.as_ref().ok_or("changed")?;
                start.validate(target, automatic)?;
                if from_workbench && automatic && !target.workbench_auto {
                    return Err("profileMismatch");
                }
                #[cfg(windows)]
                if automatic && (from_workbench || target.workbench_auto) {
                    a.auto_guard = Some(native_surface::automatic::reserve()?);
                }
                a.opening = true;
                Ok((
                    a.target.clone().ok_or("changed")?,
                    a.cancelled.clone(),
                    std::mem::take(&mut a.direct),
                ))
            })?;
            crate::startup_milestone("guide transfer requested");
            let result = native_surface::enter(&SURFACE, &target, direct, &cancelled).await;
            crate::startup_milestone(if result.is_ok() {
                "guide transfer ready"
            } else {
                "guide transfer refused"
            });
            let (state, placement, arrival) = guide.with(&binding, |a| {
                a.opening = false;
                let placement = result?;
                a.arrived()?;
                a.armed = automatic && target.navigation;
                a.placement = Some(placement);
                Ok((a.snapshot(), placement, a.runtime.binding()))
            })?;
            crate::startup_milestone("guide companion requested");
            #[cfg(windows)]
            let show = if !from_workbench
                && !(automatic && target.workbench_auto)
                && std::env::var("DCC_BUDDY_GUIDE_WEB_COACH").as_deref() == Ok("1")
            {
                coach::show(&window, &target, placement, &locale)
            } else {
                native_coach::desktop(
                    &window, &guide, arrival, target, placement, &locale, automatic, start,
                )
            };
            #[cfg(not(windows))]
            let show = coach::show(&window, &target, placement, &locale);
            if let Err(e) = show {
                coach::dismiss(&window);
                return Err(e);
            }
            Ok(state)
        }
        Command::Return { binding } => {
            let state = {
                let mut slot = guide.0.lock().map_err(|_| "busy")?;
                let a = slot.as_mut().ok_or("changed")?;
                a.runtime.tick(a.now())?;
                if a.arrival.as_ref() != Some(&binding) || a.runtime.state()["status"] != "active" {
                    return Err("changed");
                }
                if a.runtime.binding().step_id != "configure" {
                    return Err("incomplete");
                }
                a.returned()?;
                #[cfg(windows)]
                native_coach::diagnostics::record(
                    native_coach::diagnostics::Stage::AwaitingVerification,
                );
                a.arrival = None;
                a.snapshot()
            };
            coach::dismiss(&window);
            Ok(state)
        }
    }
}

#[tauri::command]
pub async fn verify_live_channel<R: tauri::Runtime>(
    window: WebviewWindow<R>,
    guide: State<'_, LiveGuide>,
    binding: Binding,
    installation_id: String,
) -> Result<Value> {
    if window.label() != "main" {
        return Err("wrong_window");
    }
    let channel = bound_channels::Challenge::new(installation_id)?;
    let (challenge, stop) = guide.with(&binding, |a| {
        if a.runtime.state()["status"] == "failed" {
            a.step(Input::Retry {})?
        }
        a.step(Input::Request {})?;
        let (tx, rx) = tokio::sync::oneshot::channel();
        a.channel = Some(channel.clone());
        a.cancel = Some(tx);
        Ok((a.runtime.binding(), rx))
    })?;
    let result = tokio::select! {
        biased;
        _ = stop => return Err("changed"),
        outcome = channel.verify() => outcome,
    };
    guide.with(&challenge, |a| {
        if a.channel.as_ref() != Some(&channel) {
            return Err("changed");
        }
        a.channel = None;
        a.cancel = None;
        a.step(if result.is_ok() {
            Input::Success {}
        } else {
            Input::Failure {}
        })?;
        #[cfg(windows)]
        native_coach::diagnostics::record(if result.is_ok() {
            native_coach::diagnostics::Stage::Verified
        } else {
            native_coach::diagnostics::Stage::Unverified
        });
        let mut state = a.snapshot();
        if let Err(error) = result {
            state["error"] = json!(error)
        }
        Ok(state)
    })
}

#[cfg(test)]
mod tests {
    use super::super::{coach::location, native_surface::Rect};
    use super::*;

    #[test]
    fn direct_launch_never_retargets_or_replays_after_a_reload() {
        let target = NativeTarget::fixture();
        let used = AtomicBool::new(false);
        for other in ["unknown:17:123", "test:18:123", "test:17:124", "test:0:0"] {
            assert!(!direct_target(&target, other, &used));
        }
        assert!(direct_target(&target, "test:17:123", &used));
        assert!(!direct_target(&target, "test:17:123", &used));
    }

    #[test]
    fn live_guide_requires_two_fresh_user_confirmations_and_an_independent_verdict() {
        let mut a = Attempt::new(Some(NativeTarget::fixture())).unwrap();
        assert!(a.returned().is_err());
        a.arrived().unwrap();
        let first = a.runtime.binding();
        assert_eq!(first.step_id, "workspace");
        assert!(a.returned().is_err());
        a.confirm(&first).unwrap();
        let bot = a.runtime.binding();
        assert_eq!(bot.step_id, "bot");
        assert!(a.confirm(&first).is_err());
        assert!(a.returned().is_err());
        a.confirm(&bot).unwrap();
        assert_eq!(a.runtime.state()["step"]["kind"], "private");
        assert!(a.confirm(&a.runtime.binding()).is_err());
        a.returned().unwrap();
        assert_eq!(a.runtime.state()["status"], "active");
        assert_eq!(a.runtime.binding().step_id, "subscribe");
        assert!(a.step(Input::Success {}).is_err());
        a.step(Input::Request {}).unwrap();
        let old = a.runtime.binding();
        a.step(Input::Failure {}).unwrap();
        a.step(Input::Retry {}).unwrap();
        a.step(Input::Request {}).unwrap();
        assert!(a.require(&old).is_err());
        assert_eq!(a.runtime.state()["status"], "verifying");
    }

    #[test]
    fn hint_placement_respects_negative_origins_and_physical_pixels() {
        let p = Placement {
            x: -2200,
            y: 0,
            width: 2200,
            height: 1400,
            scale: 2.,
            generation: Some([0; 32]),
        };
        assert_eq!(location(p, None, false).unwrap().2, "window");
        let r = Rect {
            x: -2110,
            y: 560,
            width: 128,
            height: 64,
        };
        let (x, y, side, _) = location(p, Some(r), false).unwrap();
        assert!(x >= r.x + r.width && y >= 0);
        assert_eq!(side, "left");
        assert_eq!(
            location(p, Some(Rect { x: -200, ..r }), false).unwrap().2,
            "right"
        );
        assert_eq!(
            location(p, Some(Rect { x: 20, ..r }), false).unwrap().2,
            "window"
        );
    }
}
