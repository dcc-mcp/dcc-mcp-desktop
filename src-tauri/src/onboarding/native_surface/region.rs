//! One purpose-bound, read-only request. This module never receives image
//! data and never accepts a rectangle as input authority.
use super::{Connection, DccCuaSurfaceAdapter, NativeTarget, Placement, Rect, Result};
use serde_json::{json, Value};
use std::{
    future::Future,
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};

#[derive(Clone, Copy)]
pub(crate) struct Limit {
    pub bounds: Rect,
    pub deadline: Instant,
}

#[derive(Clone, Copy, PartialEq)]
pub(crate) enum Selection {
    Cancelled,
    Expired,
    Confirmed(Rect),
}

#[derive(Clone, Copy, PartialEq)]
pub(crate) enum Outcome {
    Cancelled,
    Expired,
    Missing,
    Hint(Rect),
}

pub(crate) fn inside(outer: Rect, inner: Rect) -> bool {
    inner.width > 0
        && inner.height > 0
        && inner.x >= outer.x
        && inner.y >= outer.y
        && i64::from(inner.x) + i64::from(inner.width)
            <= i64::from(outer.x) + i64::from(outer.width)
        && i64::from(inner.y) + i64::from(inner.height)
            <= i64::from(outer.y) + i64::from(outer.height)
}

impl Limit {
    pub(crate) fn accepts(&self, selection: Rect) -> bool {
        // A ceiling is not a selection. No full-window or full-region default.
        selection != self.bounds
            && selection.width >= 8
            && selection.height >= 8
            && inside(self.bounds, selection)
    }
}

fn scope(spec: &DccCuaSurfaceAdapter, target: &NativeTarget) -> Result<Value> {
    if !target.workbench_region
        || !target.guide_target
        || !target.navigation_bot
        || spec.navigation_profile != Some("wecom_workbench_robot")
    {
        return Err("profileMismatch");
    }
    Ok(
        json!({"application_label":spec.label,"surface":"window","target_process_id":target.pid,
        "target_window_handle":target.hwnd,"observation_mode":"semantic",
        "navigation_profile":"wecom_workbench_robot_region",
        "allowed_methods":["workbench_region_prepare","workbench_region_locate"],
        "allowed_actions":[]}),
    )
}

struct Pending {
    limit: Limit,
    token: String,
}

impl Pending {
    fn from_provider(data: &Value, frame: Placement, started: Instant) -> Result<Self> {
        if data["ok"] != true
            || data["status"] != "ready"
            || data["coordinate_space"] != "physical_desktop_pixels"
            || frame.generation.is_none()
        {
            return Err("protocol");
        }
        let ttl = data["ttl_ms"]
            .as_u64()
            .filter(|t| *t > 0 && *t <= 60000)
            .ok_or("protocol")?;
        let token = data["region_ref"]
            .as_str()
            .filter(|s| !s.trim().is_empty())
            .ok_or("protocol")?;
        let bounds: Rect =
            serde_json::from_value(data["safe_bounds"].clone()).map_err(|_| "protocol")?;
        if !super::super::coach::contains(frame, bounds)
            || bounds.width > i16::MAX as i32
            || bounds.height > i16::MAX as i32
        {
            return Err("changed");
        }
        let deadline = started + Duration::from_millis(ttl);
        Ok(Self {
            limit: Limit { bounds, deadline },
            token: token.to_owned(),
        })
    }

    fn consume(self, chosen: Rect, now: Instant) -> Result<Value> {
        if now >= self.limit.deadline {
            return Err("expired");
        }
        if !self.limit.accepts(chosen) {
            return Err("outside");
        }
        Ok(json!({"region_ref":self.token,"user_confirmed":true,
            "bounds":{"x":chosen.x,"y":chosen.y,"width":chosen.width,"height":chosen.height}}))
    }
}

fn advice(data: &Value, chosen: Rect) -> Result<Outcome> {
    if data["ok"] == true {
        if let Some(r) = super::hint_rect(data).filter(|r| inside(chosen, *r)) {
            return Ok(Outcome::Hint(r));
        }
    }
    match data["status"].as_str() {
        Some("missing" | "ambiguous" | "unavailable") => Ok(Outcome::Missing),
        Some("expired") => Ok(Outcome::Expired),
        _ => Err("protocol"),
    }
}

pub(crate) async fn locate<F: Future<Output = Result<Selection>>>(
    spec: &DccCuaSurfaceAdapter,
    target: &NativeTarget,
    frame: Placement,
    stop: &AtomicBool,
    choose: impl FnOnce(Limit) -> F,
) -> Result<Outcome> {
    let args = scope(spec, target)?;
    if stop.load(Ordering::Acquire)
        || super::local_host(target)
        || super::super::trusted_app::identity(target.pid, spec.install_relative)? != target.birth
    {
        return Err("changed");
    }
    // The metadata follower has its own least-privilege lease. This connection
    // owns both region operations and is never reused as a navigation grant.
    let mut wire = Connection::new(target)?;
    let grant = wire.call("start_task", args).await?;
    let id = grant["task_id"]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or("protocol")?;
    let result = async {
        if !super::bound(&grant, target) || stop.load(Ordering::Acquire) {
            return Err("changed");
        }
        let start = Instant::now();
        let ready = wire
            .call(
                "dcc_cua_task_call",
                json!({"task_id":id,"method":"workbench_region_prepare","params":{}}),
            )
            .await?;
        let pending = Pending::from_provider(&ready, frame, start)?;
        if Instant::now() >= pending.limit.deadline {
            return Ok(Outcome::Expired);
        }
        let chosen = match choose(pending.limit).await? {
            Selection::Confirmed(rect) => rect,
            Selection::Cancelled => return Ok(Outcome::Cancelled),
            Selection::Expired => return Ok(Outcome::Expired),
        };
        if stop.load(Ordering::Acquire)
            || super::super::trusted_app::identity(target.pid, spec.install_relative)?
                != target.birth
        {
            return Err("changed");
        }
        if Instant::now() >= pending.limit.deadline {
            return Ok(Outcome::Expired);
        }
        let params = pending.consume(chosen, Instant::now())?;
        let data = wire
            .call(
                "dcc_cua_task_call",
                json!({"task_id":id,"method":"workbench_region_locate","params":params}),
            )
            .await?;
        advice(&data, chosen)
    }
    .await;
    super::release(&mut wire, id).await?;
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn region_grant_is_dedicated_and_read_only() {
        let spec = DccCuaSurfaceAdapter {
            executable: "host.exe",
            install_relative: "Host/host.exe",
            class: "Host",
            label: "Host",
            navigation_profile: Some("wecom_workbench_robot"),
            targets: &[],
        };
        let mut target = NativeTarget::fixture();
        target.guide_target = true;
        target.navigation_bot = true;
        assert!(scope(&spec, &target).is_err());
        target.workbench_region = true;
        let grant = scope(&spec, &target).unwrap();
        assert_eq!(grant["navigation_profile"], "wecom_workbench_robot_region");
        assert_eq!(grant["allowed_actions"], json!([]));
        assert_eq!(
            grant["allowed_methods"],
            json!(["workbench_region_prepare", "workbench_region_locate"])
        );
    }

    fn settings() -> (Placement, Value) {
        let p = Placement {
            x: -2300,
            y: 0,
            width: 2000,
            height: 1300,
            scale: 2.,
            generation: Some([1; 32]),
        };
        let data = json!({"ok":true,"status":"ready","region_ref":"single-use","ttl_ms":60000,"coordinate_space":"physical_desktop_pixels","safe_bounds":{"x":-2000,"y":150,"width":1500,"height":1100}});
        (p, data)
    }

    #[test]
    fn only_the_explicit_smaller_selection_can_be_submitted_once() {
        let (p, data) = settings();
        let now = Instant::now();
        let pending = || Pending::from_provider(&data, p, now).unwrap();
        let rect = Rect {
            x: -1800,
            y: 300,
            width: 240,
            height: 180,
        };
        assert!(pending().consume(pending().limit.bounds, now).is_err());
        assert!(pending().consume(Rect { x: -2001, ..rect }, now).is_err());
        assert!(pending()
            .consume(rect, now + Duration::from_secs(60))
            .is_err());
        assert_eq!(
            pending().consume(rect, now).unwrap(),
            json!({"region_ref":"single-use","user_confirmed":true,"bounds":{"x":-1800,"y":300,"width":240,"height":180}})
        );
    }
    #[test]
    fn region_response_never_grants_input() {
        let mut d = json!({"ok":true,"status":"hint_only","click_allowed":false,"coordinate_space":"physical_desktop_pixels","bounds":{"x":-1700,"y":380,"width":56,"height":20}});
        let r = Rect {
            x: -1800,
            y: 300,
            width: 240,
            height: 180,
        };
        assert!(matches!(advice(&d, r), Ok(Outcome::Hint(_))));
        d["click_allowed"] = json!(true);
        assert!(advice(&d, r).is_err());
        d["click_allowed"] = json!(false);
        d["target_ref"] = json!("unexpected");
        assert!(advice(&d, r).is_err());
        d["target_ref"] = Value::Null;
        d["bounds"]["x"] = json!(-1900);
        assert!(advice(&d, r).is_err());
    }
    #[test]
    fn untrusted_bounds_and_units_never_open_a_selector() {
        let (p, mut d) = settings();
        d["coordinate_space"] = json!("logical");
        assert!(Pending::from_provider(&d, p, Instant::now()).is_err());
        d["coordinate_space"] = json!("physical_desktop_pixels");
        d["safe_bounds"]["width"] = json!(i32::MAX);
        assert!(Pending::from_provider(&d, p, Instant::now()).is_err());
    }
}
