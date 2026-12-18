//! Full-guide handoff. A structural probe can select the next operation but
//! never confirms a course fact. The first task cannot deliver a bot click.
use super::{
    automatic::{Cue, MIN_VISIBLE},
    Connection, DccCuaSurfaceAdapter, NativeTarget, NavigationWire, Placement, Rect, Result,
    StartAt,
};
use crate::onboarding::live::native_coach::diagnostics::{record, Stage};
use serde_json::{json, Value};
use std::{
    future::Future,
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Next {
    CheckBot,
    LocateWorkbench,
    Manual(Option<Rect>),
    InputActive,
    Delivered,
}

fn plan(report: &Value, consent: bool) -> Result<Next> {
    if report["ok"] != true
        || report["status"] != "probed"
        || report["click_allowed"] != false
        || report["automatic_retry"] != false
        || !report["target_ref"].is_null()
        || !report["proposal_ref"].is_null()
    {
        return Err("protocol");
    }
    match report["reason"].as_str() {
        Some("sensitive_context") => return Err("autoSensitive"),
        // The first step may keep a passive prompt. It has no authority
        // to look up or click either entry while the user is editing.
        Some("input_active") => return Ok(Next::InputActive),
        Some("interrupted") => return Err("interrupted"),
        Some("authorization") => return Err("denied"),
        Some("focus_lost") => return Err("autoFocusLost"),
        Some("geometry_changed") => return Err("autoGeometryChanged"),
        Some("occluded") => return Err("autoOccluded"),
        Some("overlay_exclusion") => return Err("protection"),
        _ => {}
    }
    // A custom-drawn child is not a missing external process. Require
    // agreement on both its instance and its permitted interior before
    // offering a review. This plan never substitutes for the user's gesture.
    if report["same_process_panel"] == true && report["confirmed_region_supported"] == true {
        if !consent
            || report["known_layout"] != true
            || report["drawn_panel_bound"] != true
            || report["drawn_panel_area"] != true
            || report["same_process_multiple_panels"] != false
            || report["visible_foreign"] != false
        {
            return Err("autoArea");
        }
    }
    // A signed opaque shell can only produce a user-confirmed proposal.
    // It does not prove that Workbench (or a particular app) is open.
    if report["confirmed_region_supported"] == true
        && report["known_layout"] == true
        && consent
        && matches!(
            report["reason"].as_str(),
            Some(
                "workbench_unverified"
                    | "no_visible_foreign"
                    | "area_unverified"
                    | "cards_unverified"
                    | "ready"
            )
        )
    {
        return Ok(Next::CheckBot);
    }
    match report["reason"].as_str() {
        Some("ready") => Ok(Next::CheckBot),
        Some(
            "workbench_unverified"
            | "no_visible_foreign"
            | "area_unverified"
            | "cards_unverified"
            | "missing",
        ) if report["workbench_selected"] == true || report["workbench_landmark"] == true => {
            Ok(Next::CheckBot)
        }
        Some("workbench_unverified" | "no_visible_foreign" | "missing")
            if report["workbench_selected"] == false && report["workbench_landmark"] == false =>
        {
            Ok(Next::LocateWorkbench)
        }
        Some("root_structure" | "shell_geometry" | "area_unverified" | "cards_unverified") => {
            Ok(Next::Manual(None))
        }
        Some("timeout") => Err("autoTimeout"),
        Some("uia_unavailable") => Err("autoAccessibility"),
        _ => Err("autoUnavailable"),
    }
}

async fn first<W, F, Fut>(
    wire: &mut W,
    id: &str,
    frame: Placement,
    stop: &AtomicBool,
    display: &mut F,
) -> Result<Next>
where
    W: NavigationWire,
    F: FnMut(Cue) -> Fut,
    Fut: Future<Output = Result<u64>>,
{
    if stop.load(Ordering::Acquire) {
        return Err("interrupted");
    }
    let seen = wire
        .request(json!({"task_id":id,"method":"navigation_observe","params":{"index":0}}))
        .await?;
    if stop.load(Ordering::Acquire) {
        return Err("interrupted");
    }
    if let Some(r) = super::hint_rect(&seen) {
        return Ok(Next::Manual(Some(r)));
    }
    let Some((reference, ttl)) = super::reference(&seen) else {
        return match seen["status"].as_str() {
            Some("missing" | "ambiguous" | "unavailable") => Ok(Next::Manual(None)),
            _ => Err("protocol"),
        };
    };
    let expires = Instant::now() + ttl;
    let rect = super::unique_rect(&seen)
        .filter(|r| super::super::coach::contains(frame, *r))
        .ok_or("changed")?;
    let hwnd = display(Cue::Workspace(rect)).await?;
    if hwnd == 0 || stop.load(Ordering::Acquire) {
        return Err("interrupted");
    }
    let since = Instant::now();
    if display(Cue::Hold(hwnd)).await? != hwnd || since.elapsed() < MIN_VISIBLE {
        return Err("cueUnavailable");
    }
    if display(Cue::Withdraw(hwnd)).await? != hwnd || stop.load(Ordering::Acquire) {
        return Err("interrupted");
    }
    if Instant::now() >= expires {
        return Err("autoExpired");
    }
    let result = wire
        .request(json!({"task_id":id,"method":"navigation_click",
        "params":{"index":0,"target_ref":reference}}))
        .await;
    match result {
        Ok(reply) if reply["ok"] == true && reply["status"] == "dispatched" => Ok(Next::Delivered),
        Err(e @ ("denied" | "navigationRefused" | "protection" | "interrupted" | "changed")) => {
            Err(e)
        }
        _ => Err("uncertain"),
    }
}

pub(crate) async fn enter<F, Fut>(
    spec: &DccCuaSurfaceAdapter,
    target: &NativeTarget,
    frame: Placement,
    stop: &AtomicBool,
    mut display: F,
) -> Result<Next>
where
    F: FnMut(Cue) -> Fut,
    Fut: Future<Output = Result<u64>>,
{
    if stop.load(Ordering::Acquire)
        || super::local_host(target)
        || frame.generation.is_none()
        || super::super::trusted_app::identity(target.pid, spec.install_relative)? != target.birth
    {
        return Err("changed");
    }
    if !target.workbench_probe || !target.workbench_auto || !target.navigation_bot {
        return Err("profileMismatch");
    }
    let mut wire = Connection::new(target)?;
    let mut scope = json!({"surface":"window","application_label":spec.label,
        "target_process_id":target.pid,"target_window_handle":target.hwnd,
        "observation_mode":"semantic","navigation_profile":"wecom_workbench_robot_auto",
        "allowed_methods":["workbench_auto_probe"],"allowed_actions":[]});
    record(Stage::WorkbenchProbe);
    let grant = wire.call("start_task", scope.clone()).await?;
    let id = grant["task_id"]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or("protocol")?;
    let next = async {
        if !super::bound(&grant, target) || stop.load(Ordering::Acquire) {
            return Err("changed");
        }
        let info = wire
            .request(json!({"task_id":id,"method":"workbench_auto_probe","params":{}}))
            .await?;
        plan(&info, target.workbench_auto_consent)
    }
    .await;
    super::release(&mut wire, id).await?;
    if stop.load(Ordering::Acquire) {
        return Err("interrupted");
    }
    match next? {
        Next::CheckBot => {
            record(Stage::WorkbenchCandidate);
            return Ok(Next::CheckBot);
        }
        paused @ (Next::Manual(_) | Next::InputActive) => return Ok(paused),
        Next::LocateWorkbench => {}
        Next::Delivered => return Err("protocol"),
    }
    // A new scope and fresh index-0 reference are required. There is
    // deliberately no loop over indices or reactivation after this point.
    StartAt::Workspace.authorize(spec, target, true, &mut scope)?;
    record(Stage::WorkbenchLookup);
    let grant = wire.call("start_task", scope).await?;
    let id = grant["task_id"]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or("protocol")?;
    let result = if super::bound(&grant, target) {
        first(&mut wire, id, frame, stop, &mut display).await
    } else {
        Err("changed")
    };
    super::release(&mut wire, id).await?;
    if result == Ok(Next::Delivered) {
        record(Stage::WorkbenchDelivered);
        // A delivered request alone cannot advance the GuideKit session.
        tokio::time::sleep(Duration::from_millis(650)).await;
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn text_input_preempts_both_an_application_offer_and_a_navigation_request() {
        let mut report = json!({"ok":true,"status":"probed","click_allowed":false,
            "automatic_retry":false,"reason":"input_active","workbench_selected":false,
            "workbench_landmark":false,"confirmed_region_supported":false});
        assert_eq!(plan(&report, false), Ok(Next::InputActive));
        report["known_layout"] = json!(true);
        report["confirmed_region_supported"] = json!(true);
        report["workbench_selected"] = json!(true);
        assert_eq!(plan(&report, true), Ok(Next::InputActive));
        report["target_ref"] = json!("unexpected");
        assert_eq!(plan(&report, true), Err("protocol"));
    }
    #[test]
    fn a_probe_can_skip_navigation_but_never_creates_input_authority() {
        let mut report = json!({"ok":true,"status":"probed","click_allowed":false,"automatic_retry":false,
             "reason":"ready","workbench_selected":true,"workbench_landmark":true});
        assert_eq!(plan(&report, false), Ok(Next::CheckBot));
        report["reason"] = json!("workbench_unverified");
        assert_eq!(plan(&report, true), Ok(Next::CheckBot));
        report["workbench_selected"] = json!(false);
        report["workbench_landmark"] = json!(false);
        assert_eq!(plan(&report, false), Ok(Next::LocateWorkbench));
        report["known_layout"] = json!(true);
        report["confirmed_region_supported"] = json!(true);
        assert_eq!(plan(&report, true), Ok(Next::CheckBot));
        report["reason"] = json!("sensitive_context");
        assert_eq!(plan(&report, true), Err("autoSensitive"));
        report["reason"] = json!("root_structure");
        report["confirmed_region_supported"] = json!(false);
        assert_eq!(plan(&report, true), Ok(Next::Manual(None)));
        report["target_ref"] = json!("untrusted");
        assert!(plan(&report, true).is_err());
    }

    #[tokio::test]
    async fn one_workbench_delivery_never_calls_index_one_on_the_first_lease() {
        struct Wire(Vec<String>);
        impl NavigationWire for Wire {
            async fn request(&mut self, args: Value) -> Result<Value> {
                assert_eq!(args["params"]["index"], 0);
                self.0.push(args["method"].as_str().unwrap().to_owned());
                match self.0.len() {
                    1 => Ok(
                        json!({"ok":true,"status":"unique","click_allowed":true,"ttl_ms":3000,
                        "target_ref":"one","coordinate_space":"physical_desktop_pixels",
                        "bounds":{"x":-980,"y":10,"width":63,"height":49}}),
                    ),
                    2 => {
                        assert_eq!(args["params"]["target_ref"], "one");
                        Ok(json!({"ok":true,"status":"dispatched"}))
                    }
                    _ => panic!("attempt replayed"),
                }
            }
        }
        let mut wire = Wire(Vec::new());
        let frame = Placement {
            x: -1000,
            y: 0,
            width: 1000,
            height: 710,
            scale: 1.,
            generation: Some([1; 32]),
        };
        let mut present = |cue| async move {
            match cue {
                Cue::Workspace(_) | Cue::Withdraw(92) => {}
                Cue::Hold(92) => tokio::time::sleep(MIN_VISIBLE).await,
                _ => panic!("wrong cue"),
            }
            Ok(92)
        };
        assert_eq!(
            first(
                &mut wire,
                "new",
                frame,
                &AtomicBool::new(false),
                &mut present
            )
            .await,
            Ok(Next::Delivered)
        );
        assert_eq!(wire.0, ["navigation_observe", "navigation_click"]);
    }
}

#[cfg(test)]
mod drawn_panel_tests {
    use super::*;
    #[test]
    fn a_verified_same_process_child_requests_only_a_fresh_application_check() {
        let facts = json!({"ok":true,"status":"probed","reason":"no_visible_foreign",
            "click_allowed":false,"automatic_retry":false,"same_process_panel":true,
            "same_process_multiple_panels":false,"visible_foreign":false,"known_layout":true,
            "drawn_panel_bound":true,"drawn_panel_area":true,"confirmed_region_supported":true});
        assert_eq!(plan(&facts, true), Ok(Next::CheckBot));
        assert_eq!(plan(&facts, false), Err("autoArea"));
        for key in [
            "drawn_panel_bound",
            "drawn_panel_area",
            "known_layout",
            "visible_foreign",
            "same_process_multiple_panels",
        ] {
            let mut stale = facts.clone();
            stale[key] = Value::Null;
            assert_eq!(plan(&stale, true), Err("autoArea"));
        }
        let mut editing = facts.clone();
        editing["reason"] = json!("input_active");
        assert_eq!(plan(&editing, true), Ok(Next::InputActive));
    }
}
