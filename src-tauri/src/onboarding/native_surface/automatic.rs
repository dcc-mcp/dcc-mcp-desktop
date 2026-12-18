//! A single authorized Workbench action. Recognition, presentation proof and
//! dispatch stay in one local lease. The UI never sees either provider token.
use super::{
    Connection, DccCuaSurfaceAdapter, NativeTarget, NavigationWire, Placement, Rect, Result,
};
use crate::onboarding::live::native_coach::diagnostics::{record, Stage};
use serde_json::{json, Value};
use std::sync::Arc;
use std::{
    future::Future,
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};

pub(crate) const MIN_VISIBLE: Duration = Duration::from_millis(620);

#[derive(Clone, Debug)]
pub(crate) enum Cue {
    Clear,
    Offer(Rect, Instant),
    AwaitOffer(u64, Instant, Arc<AtomicBool>),
    CloseOffer(u64),
    Point(Rect),
    Workspace(Rect),
    Hold(u64),
    Withdraw(u64),
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Outcome {
    Hint(Rect),
    Missing,
    Ambiguous,
    Dispatched,
}

// The command line quick entry runs before Tauri's single-instance check.
// Share a non-persistent session-local guard with the desktop form, so a
// double launch cannot authorize a second navigation during private setup.
pub(crate) fn reserve() -> Result<std::os::windows::io::OwnedHandle> {
    use std::os::windows::io::{FromRawHandle, OwnedHandle};
    use windows_sys::Win32::{
        Foundation::{GetLastError, ERROR_ALREADY_EXISTS},
        System::Threading::CreateMutexW,
    };
    // SAFETY: the mutex is created without initial ownership. Lifetime of the kernel
    // object is the lifetime of the checked, owned handle.
    unsafe {
        #[cfg(not(test))]
        let name = windows_sys::core::w!("Local\\DccBuddyAutoWorkbenchGuide");
        #[cfg(test)]
        let name = windows_sys::core::w!("Local\\DccBuddyAutoWorkbenchGuideTest");
        let raw = CreateMutexW(std::ptr::null(), 0, name);
        if raw.is_null() {
            return Err("busy");
        }
        let existed = GetLastError() == ERROR_ALREADY_EXISTS;
        let handle = OwnedHandle::from_raw_handle(raw);
        if existed {
            return Err("busy");
        }
        Ok(handle)
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Destination {
    Rail,
    Panel,
    Apps { confirmation: bool },
}

fn scope(
    spec: &DccCuaSurfaceAdapter,
    target: &NativeTarget,
    destination: Destination,
) -> Result<Value> {
    if !target.guide_target
        || !target.workbench_auto
        || !target.navigation_bot
        || spec.navigation_profile != Some("wecom_workbench_robot")
        || target.pid == 0
        || target.hwnd == 0
    {
        return Err("profileMismatch");
    }
    let mut methods = vec![
        "workbench_auto_observe",
        "workbench_auto_presented",
        "workbench_auto_open",
    ];
    let (profile, action) = match destination {
        Destination::Panel if target.workbench_panel && target.workbench_rail => {
            ("wecom_workbench_panel", "workbench_panel_open")
        }
        Destination::Panel => return Err("profileMismatch"),
        Destination::Rail if target.workbench_rail => {
            ("wecom_workbench_rail", "workbench_rail_open")
        }
        Destination::Rail => return Err("profileMismatch"),
        Destination::Apps { confirmation } => {
            if confirmation {
                if !target.workbench_auto_consent {
                    return Err("profileMismatch");
                }
                methods.insert(1, "workbench_auto_confirm");
            }
            ("wecom_workbench_robot_auto", "workbench_auto_open")
        }
    };
    Ok(json!({"application_label":spec.label,"surface":"window",
        "target_process_id":target.pid,"target_window_handle":target.hwnd,
        "navigation_profile":profile,"observation_mode":"semantic",
        "allowed_methods":methods,
        "allowed_actions":[{"action":action,"input_kind":"navigation",
            "authorization_category":"navigation","secret_input":false}]}))
}

fn active(stop: &AtomicBool, expires: Instant) -> Result<()> {
    if stop.load(Ordering::Acquire) {
        return Err("interrupted");
    }
    if Instant::now() >= expires {
        return Err("autoExpired");
    }
    Ok(())
}

fn token<'a>(data: &'a Value, key: &str) -> Result<&'a str> {
    data[key]
        .as_str()
        .filter(|s| !s.trim().is_empty() && s.len() <= 512)
        .ok_or("protocol")
}

/// This optional scope receives only an immutable proposal. The provider,
/// never the renderer, must witness the physical press and release.
async fn confirm_proposal<W, F, Fut>(
    wire: &mut W,
    id: &str,
    frame: Placement,
    stop: &AtomicBool,
    display: &mut F,
    primary_cue: u64,
    data: Value,
) -> Result<Value>
where
    W: NavigationWire,
    F: FnMut(Cue) -> Fut,
    Fut: Future<Output = Result<u64>>,
{
    if data["ok"] != true
        || data["status"] != "confirmation_required"
        || data["coordinate_space"] != "physical_desktop_pixels"
        || data["click_allowed"] != false
        || data["automatic_retry"] != false
        || !data["target_ref"].is_null()
        || !data["presentation_ref"].is_null()
    {
        return Err("protocol");
    }
    let reference = token(&data, "proposal_ref")?;
    let area = super::valid_bounds(&data)
        .filter(|r| {
            // Mirror the provider's absolute limits without deriving a crop.
            // The proposal must also leave the host boundary unobscured.
            super::super::coach::contains(frame, *r)
                && r.x > frame.x
                && r.y > frame.y
                && r.x.saturating_add(r.width) < frame.x.saturating_add(frame.width)
                && r.y.saturating_add(r.height) < frame.y.saturating_add(frame.height)
                && (32..=4096).contains(&r.width)
                && (12..=4096).contains(&r.height)
                && r.width * r.height <= 1_500_000
                && f64::from(r.width) >= 180. * frame.scale
                && f64::from(r.height) >= 120. * frame.scale
        })
        .ok_or("autoArea")?;
    let ttl = data["ttl_ms"]
        .as_u64()
        .filter(|ms| *ms > 0 && *ms <= 20000)
        .ok_or("protocol")?;
    let deadline = Instant::now() + Duration::from_millis(ttl);
    active(stop, deadline)?;
    let hwnd = display(Cue::Offer(area, deadline)).await?;
    if hwnd == 0 || hwnd == primary_cue {
        return Err("cueUnavailable");
    }
    let done = Arc::new(AtomicBool::new(false));
    // Only the provider can decide whether the gesture met its deadline.
    // A timely gesture can be followed by up to seven seconds of local OCR.
    // Keep the metadata guard alive for that reply. Do not extend the button.
    let response_deadline = deadline + Duration::from_secs(10);
    let waiting = display(Cue::AwaitOffer(hwnd, response_deadline, done.clone()));
    let confirm = async {
        record(Stage::AutoConfirming);
        let response = match active(stop, deadline) {
            Ok(()) => {
                wire.request(json!({"task_id":id,"method":"workbench_auto_confirm",
                "params":{"proposal_ref":reference,"cue_hwnd":hwnd}}))
                    .await
            }
            Err(code) => Err(code),
        };
        if !response.as_ref().is_ok_and(|data| data["ok"] == true) {
            record(Stage::AutoConfirmFailed);
        }
        done.store(true, Ordering::Release);
        response
    };
    let (result, observed) = tokio::join!(confirm, waiting);
    // A negative, timed-out, or interrupted request consumes its entire lease.
    let closed = display(Cue::CloseOffer(hwnd)).await;
    if observed? != hwnd || closed? != hwnd {
        return Err("cueUnavailable");
    }
    active(stop, response_deadline)?;
    let hit = match result {
        Err("cueUnavailable") if Instant::now() >= deadline => return Err("autoExpired"),
        other => other?,
    };
    match hit["status"].as_str() {
        Some("missing") => return Err("autoMissing"),
        Some("ambiguous") => return Err("autoAmbiguous"),
        _ => {}
    }
    let rect = super::unique_rect(&hit)
        .or_else(|| super::hint_rect(&hit))
        .ok_or("protocol")?;
    if !super::region::inside(area, rect) {
        return Err("autoArea");
    }
    record(Stage::AutoConfirmed);
    Ok(hit)
}

async fn sequence<W, F, Fut>(
    wire: &mut W,
    id: &str,
    frame: Placement,
    stop: &AtomicBool,
    destination: Destination,
    mut display: F,
) -> Result<Outcome>
where
    W: NavigationWire,
    F: FnMut(Cue) -> Fut,
    Fut: Future<Output = Result<u64>>,
{
    if stop.load(Ordering::Acquire) {
        return Err("interrupted");
    }
    if frame.generation.is_none() {
        return Err("changed");
    }
    let cue = display(Cue::Clear).await?;
    if cue == 0 || stop.load(Ordering::Acquire) {
        return Err("interrupted");
    }
    record(Stage::AutoObserving);
    let observation = wire
        .request(json!({"task_id":id,"method":"workbench_auto_observe","params":{}}))
        .await;
    record(
        if observation.as_ref().is_ok_and(|data| data["ok"] == true) {
            Stage::AutoObserved
        } else {
            Stage::AutoObservationFailed
        },
    );
    let result = match observation {
        Ok(plan) if plan["status"] == "confirmation_required" => {
            if !matches!(destination, Destination::Apps { confirmation: true }) {
                return Err("profileMismatch");
            }
            confirm_proposal(wire, id, frame, stop, &mut display, cue, plan).await
        }
        result => result,
    };
    // Negative findings are the same before and after the optional physical
    // gesture. Offer a manual choice after releasing this lease, never replay.
    let observation = match result {
        Err("autoMissing") => return Ok(Outcome::Missing),
        Err("autoAmbiguous") => return Ok(Outcome::Ambiguous),
        other => other?,
    };
    let received = Instant::now();
    if stop.load(Ordering::Acquire) {
        return Err("interrupted");
    }
    let inside = |r: &Rect| super::super::coach::contains(frame, *r);
    if let Some(rect) = super::hint_rect(&observation).filter(inside) {
        if destination == Destination::Panel
            || (destination == Destination::Rail
                && (observation["context"] != "workbench_rail"
                    || observation["highlighted"] != true
                    || observation["automatic_retry"] != false))
        {
            return Err("protocol");
        }
        return Ok(Outcome::Hint(rect));
    }
    match observation["status"].as_str() {
        Some("missing") => return Ok(Outcome::Missing),
        Some("ambiguous") => return Ok(Outcome::Ambiguous),
        Some("unavailable") => return Err("autoUnavailable"),
        Some("unique")
            if observation["click_allowed"] == true
                && match destination {
                    Destination::Rail => {
                        observation["context"] == "workbench_rail"
                            && observation["source"] == "local_ocr"
                    }
                    Destination::Panel => {
                        observation["context"] == "workbench_panel"
                            && observation["source"] == "local_ocr"
                    }
                    Destination::Apps { .. } => observation["context"] == "workbench_apps",
                }
                && observation["automatic_retry"] == false
                && matches!(
                    observation["source"].as_str(),
                    Some("semantic" | "local_ocr")
                ) => {}
        _ => return Err("protocol"),
    }
    let rect = super::unique_rect(&observation)
        .filter(inside)
        .ok_or("changed")?;
    if destination == Destination::Rail {
        // Reject an app-area rectangle even if it has been mislabeled by a
        // mismatched provider. The provider independently binds the crop.
        let dip = |n: i32| (n as f64 * frame.scale).ceil() as i64;
        let left = i64::from(rect.x) - i64::from(frame.x);
        let top = i64::from(rect.y) - i64::from(frame.y);
        if left < dip(16)
            || left + i64::from(rect.width) > dip(108)
            || top < dip(88)
            || top + i64::from(rect.height) > i64::from(frame.height) - dip(96)
            || !(dip(6)..=dip(26)).contains(&i64::from(rect.height))
        {
            return Err("railUnverified");
        }
    }
    let target_ref = token(&observation, "target_ref")?;
    let ttl = observation["ttl_ms"]
        .as_u64()
        .filter(|v| *v > 0 && *v <= 8000)
        .ok_or("protocol")?;
    let expires = received + Duration::from_millis(ttl);
    let point = match destination {
        Destination::Rail => Cue::Workspace(rect),
        Destination::Apps { .. } | Destination::Panel => Cue::Point(rect),
    };
    if display(point).await? != cue {
        return Err("cueUnavailable");
    }
    active(stop, expires)?;
    // The provider checks its own presenter twice. Run those checks during
    // one visible interval, using a distinct, warmed state-only connection to
    // monitor focus. Await both paths, including cleanup on a negative result.
    record(Stage::AutoPresenting);
    let visible = Instant::now();
    if expires.saturating_duration_since(visible) <= MIN_VISIBLE {
        return Err("autoExpired");
    }
    let (proof, held) = tokio::join!(
        wire.request(json!({"task_id":id,"method":"workbench_auto_presented",
            "params":{"target_ref":target_ref,"cue_hwnd":cue}})),
        display(Cue::Hold(cue))
    );
    if held.is_err() || proof.is_err() {
        record(Stage::AutoPresentationFailed)
    }
    let held = held?;
    let proof = proof?;
    if proof["ok"] != true
        || proof["status"] != "presented"
        || held != cue
        || visible.elapsed() < MIN_VISIBLE
    {
        return Err("cueUnavailable");
    }
    let presentation = token(&proof, "presentation_ref")?;
    let remaining = proof
        .get("ttl_ms")
        .map(|v| {
            v.as_u64()
                .filter(|v| *v > 0 && *v <= ttl)
                .ok_or("autoExpired")
        })
        .transpose()?
        .unwrap_or(ttl);
    let expires = expires.min(visible + Duration::from_millis(remaining));
    active(stop, expires)?;
    if display(Cue::Withdraw(cue)).await? != cue {
        return Err("cueUnavailable");
    }
    active(stop, expires)?;
    record(Stage::AutoOpening);
    let reply = wire
        .request(json!({"task_id":id,"method":"workbench_auto_open",
        "params":{"target_ref":target_ref,"presentation_ref":presentation}}))
        .await;
    if reply.is_err() {
        record(Stage::AutoOpenFailed)
    }
    match reply {
        Ok(v) if v["ok"] == true && v["status"] == "dispatched" => Ok(Outcome::Dispatched),
        // Only closed, explicit pre-dispatch refusals can be reported as
        // such. A lost transport after submission may hide a delivered click.
        Err(
            code @ ("denied" | "navigationRefused" | "protection" | "interrupted" | "changed"
            | "cueUnavailable" | "ocrUnavailable"),
        ) => Err(code),
        Err(code) if code.starts_with("auto") => Err(code),
        _ => Err("uncertain"),
    }
}

pub(crate) async fn open<F, Fut>(
    spec: &DccCuaSurfaceAdapter,
    target: &NativeTarget,
    frame: Placement,
    stop: &AtomicBool,
    destination: Destination,
    display: F,
) -> Result<Outcome>
where
    F: FnMut(Cue) -> Fut,
    Fut: Future<Output = Result<u64>>,
{
    let args = scope(spec, target, destination)?;
    if stop.load(Ordering::Acquire)
        || super::local_host(target)
        || super::super::trusted_app::identity(target.pid, spec.install_relative)? != target.birth
    {
        return Err("changed");
    }
    record(Stage::AutoStarting);
    let mut conn = Connection::new(target)?;
    let grant = conn
        .call("start_task", args)
        .await
        .inspect_err(|_| record(Stage::AutoStartFailed))?;
    let id = token(&grant, "task_id")?;
    let result = if super::bound(&grant, target) {
        record(Stage::AutoBound);
        sequence(&mut conn, id, frame, stop, destination, display).await
    } else {
        record(Stage::AutoBindingMismatch);
        Err("changed")
    };
    super::release(&mut conn, id).await?;
    record(Stage::AutoReleased);
    result
}

#[cfg(test)]
mod tests;
