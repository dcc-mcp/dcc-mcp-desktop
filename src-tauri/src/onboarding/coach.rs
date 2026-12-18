//! Host-owned, non-activating guidance. All external geometry comes from the scoped adapter.
use super::native_surface::{NativeTarget, Placement, Rect};
use tauri::{Manager, PhysicalPosition, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

pub const LABEL: &str = "guide-coach";
pub(super) const WIDTH: f64 = 288.;
pub(super) const HEIGHT: f64 = 152.;
type Result<T> = std::result::Result<T, &'static str>;

/// An explicitly user-marked point is presentation-only. It is scoped to one
/// step and one client size, never persisted or converted into input.
#[derive(Clone, Copy, PartialEq)]
pub struct Mark {
    original: Placement,
    dx: i32,
    dy: i32,
}

impl Mark {
    pub fn new(p: Placement, x: i32, y: i32) -> Result<Self> {
        let dx = x.checked_sub(p.x).ok_or("outside")?;
        let dy = y.checked_sub(p.y).ok_or("outside")?;
        if !(0..p.width).contains(&dx) || !(0..p.height).contains(&dy) {
            return Err("outside");
        }
        Ok(Self {
            original: p,
            dx,
            dy,
        })
    }
    pub fn resolve(self, p: Placement) -> Option<Rect> {
        if (Placement {
            x: p.x,
            y: p.y,
            ..self.original
        }) != p
        {
            return None;
        }
        Some(Rect {
            x: p.x.checked_add(self.dx)?,
            y: p.y.checked_add(self.dy)?,
            width: 1,
            height: 1,
        })
    }
}

#[test]
fn mark_tracks_translation_but_never_an_untrusted_or_reflowed_frame() {
    let p = Placement {
        x: -1024,
        y: -10,
        width: 1000,
        height: 760,
        generation: Some([0; 32]),
        scale: 1.25,
    };
    let mark = Mark::new(p, -990, 12).unwrap();
    assert!(Mark::new(p, 10, 12).is_err());
    assert_eq!(mark.resolve(Placement { x: 500, ..p }).unwrap().x, 534);
    assert!(mark.resolve(Placement { width: 960, ..p }).is_none());
    assert!(mark.resolve(Placement { scale: 2., ..p }).is_none());
    assert!(mark
        .resolve(Placement {
            generation: Some([8; 32]),
            ..p
        })
        .is_none());
}

pub fn dismiss<R: tauri::Runtime>(window: &WebviewWindow<R>) {
    if let Some(coach) = window.app_handle().get_webview_window(LABEL) {
        let _ = coach.destroy();
    }
}

pub fn show<R: tauri::Runtime>(
    window: &WebviewWindow<R>,
    target: &NativeTarget,
    p: Placement,
    locale: &str,
) -> Result<()> {
    let lang = match locale {
        "zh-CN" => "zh-CN",
        "ja-JP" => "ja-JP",
        _ => "en-US",
    };
    let url = format!("guide.html?companion=1&lang={lang}");
    let builder =
        WebviewWindowBuilder::new(window.app_handle(), LABEL, WebviewUrl::App(url.into()))
            .title("DCC Buddy")
            .inner_size(WIDTH, HEIGHT)
            .resizable(false)
            .decorations(false)
            .transparent(true)
            .shadow(false)
            .visible(false)
            .focused(false)
            .focusable(false)
            .skip_taskbar(true);
    // An owned tool window stays above this one host only. Windows also hides it when
    // the owner minimizes, even if the metadata task is waiting for a reply.
    #[cfg(windows)]
    let builder = builder.owner_raw(windows::Win32::Foundation::HWND(
        target.hwnd as usize as *mut _,
    ));
    #[cfg(not(windows))]
    let _ = target;
    let coach = builder.build().map_err(|_| "coach")?;
    place(&coach, p, None)?;
    coach.show().map_err(|_| "coach")?;
    crate::startup_milestone("guide companion show requested");
    Ok(())
}

pub fn place<R: tauri::Runtime>(
    window: &WebviewWindow<R>,
    p: Placement,
    anchor: Option<Rect>,
) -> Result<(&'static str, f64)> {
    let monitors = window.available_monitors().map_err(|_| "coach")?;
    let area = monitors
        .iter()
        .filter_map(|monitor| {
            let work = monitor.work_area();
            let left = p.x.max(work.position.x);
            let top = p.y.max(work.position.y);
            let right =
                p.x.saturating_add(p.width)
                    .min(work.position.x.saturating_add_unsigned(work.size.width));
            let bottom =
                p.y.saturating_add(p.height)
                    .min(work.position.y.saturating_add_unsigned(work.size.height));
            (right > left && bottom > top).then(|| Placement {
                x: left,
                y: top,
                width: right - left,
                height: bottom - top,
                scale: monitor.scale_factor(),
                ..p
            })
        })
        .max_by_key(|area| monitor_score(*area, anchor))
        .ok_or("coach")?;
    let (x, y, side) = location(area, anchor);
    window
        .set_position(PhysicalPosition::new(x, y))
        .map_err(|_| "coach")?;
    let offset = anchor
        .filter(|_| side != "window")
        .map(|r| {
            ((f64::from(r.y) + f64::from(r.height) / 2. - f64::from(y)) / area.scale)
                .clamp(14., HEIGHT - 14.)
        })
        .unwrap_or(HEIGHT / 2.);
    Ok((side, offset))
}

pub(super) fn contains(p: Placement, r: Rect) -> bool {
    r.width > 0
        && r.height > 0
        && r.x >= p.x
        && r.y >= p.y
        && r.x
            .checked_add(r.width)
            .is_some_and(|x| x <= p.x.saturating_add(p.width))
        && r.y
            .checked_add(r.height)
            .is_some_and(|y| y <= p.y.saturating_add(p.height))
}

fn monitor_score(area: Placement, anchor: Option<Rect>) -> (bool, i64) {
    let preferred = anchor.is_some_and(|r| {
        let cx = r.x.saturating_add(r.width / 2);
        let cy = r.y.saturating_add(r.height / 2);
        (area.x..area.x.saturating_add(area.width)).contains(&cx)
            && (area.y..area.y.saturating_add(area.height)).contains(&cy)
    });
    (preferred, i64::from(area.width) * i64::from(area.height))
}

#[test]
fn anchor_monitor_wins_over_larger_intersection() {
    let left = Placement {
        x: -940,
        y: -500,
        width: 940,
        height: 1200,
        scale: 2.,
        generation: None,
    };
    let right = Placement {
        x: 0,
        y: 0,
        width: 1420,
        height: 1080,
        scale: 1.,
        generation: None,
    };
    let r = Rect {
        x: -870,
        y: 30,
        width: 98,
        height: 60,
    };
    assert!(monitor_score(left, Some(r)) > monitor_score(right, Some(r)));
    assert!(monitor_score(right, None) > monitor_score(left, None));
    let (x, _, side) = location(left, Some(r));
    assert_eq!(side, "left");
    assert_eq!(x, -870 + 98 + 28);
}

// All inputs are physical desktop pixels, including monitors left of the primary.
pub(super) fn location(p: Placement, anchor: Option<Rect>) -> (i32, i32, &'static str) {
    let gap = (14. * p.scale) as i32;
    let width = (WIDTH * p.scale).ceil() as i32;
    let height = (HEIGHT * p.scale).ceil() as i32;
    let right = p.x.saturating_add((p.width - width - gap).max(0));
    let bottom = p.y.saturating_add((p.height - height - gap).max(0));
    if let Some(r) = anchor {
        let end = r.x.saturating_add(r.width);
        let base = r.y.saturating_add(r.height);
        if r.x >= p.x
            && r.y >= p.y
            && end <= p.x.saturating_add(p.width)
            && base <= p.y.saturating_add(p.height)
        {
            let y =
                r.y.saturating_add(r.height / 2)
                    .saturating_sub(height / 2)
                    .clamp(p.y, bottom);
            if end.saturating_add(gap) <= right {
                return (end + gap, y, "left");
            }
            if r.x.saturating_sub(gap + width) >= p.x {
                return (r.x - gap - width, y, "right");
            }
            if base.saturating_add(gap) <= bottom {
                return (right, base + gap, "window");
            }
            if r.y.saturating_sub(gap + height) >= p.y {
                return (right, r.y - gap - height, "window");
            }
        }
    }
    (right, bottom, "window")
}
