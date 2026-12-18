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
    // A fixed-size WebView cannot use the compact native scale. Hide it
    // before failing so its previous rectangle cannot cover the new target.
    let Some((x, y, side, _)) = location(area, anchor, false) else {
        window.hide().map_err(|_| "coach")?;
        return Err("coach");
    };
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
    let (x, _, side, _) = location(left, Some(r), true).unwrap();
    assert_eq!(side, "left");
    assert_eq!(x, -870 + 98 + 28);
}

/// Place the entire bubble in the allowed physical work area. No position
/// means the renderer must hide the old bubble, never clamp it over the target.
/// Only the native renderer can scale its drawing and hit tests together.
pub(super) fn location(
    p: Placement,
    anchor: Option<Rect>,
    compact: bool,
) -> Option<(i32, i32, &'static str, f64)> {
    if !p.scale.is_finite() || p.scale <= 0. || p.width <= 0 || p.height <= 0 {
        return None;
    }
    let right = p.x.checked_add(p.width)?;
    let bottom = p.y.checked_add(p.height)?;
    let fit = |scale: f64| {
        let gap = (14. * scale).round() as i32;
        let width = (WIDTH * scale).ceil() as i32;
        let height = (HEIGHT * scale).ceil() as i32;
        let max_x = right.checked_sub(width)?;
        let max_y = bottom.checked_sub(height)?;
        if max_x < p.x || max_y < p.y {
            return None;
        }
        let edge = || {
            Some((
                max_x.saturating_sub(gap).max(p.x),
                max_y.saturating_sub(gap).max(p.y),
                "window",
                scale,
            ))
        };
        let Some(r) = anchor else { return edge() };
        if r.width <= 0 || r.height <= 0 {
            return None;
        }
        let end = r.x.checked_add(r.width)?;
        let base = r.y.checked_add(r.height)?;
        if end <= p.x || r.x >= right || base <= p.y || r.y >= bottom {
            return edge();
        }
        // A straddling target still excludes its visible part. Do not point
        // at a centre on a different monitor.
        let center_x = r.x + r.width / 2;
        let center_y = r.y + r.height / 2;
        let points_here = (p.x..right).contains(&center_x) && (p.y..bottom).contains(&center_y);
        let y = center_y.saturating_sub(height / 2).clamp(p.y, max_y);
        if let Some(x) = end.checked_add(gap).filter(|x| *x <= max_x) {
            return Some((x, y, if points_here { "left" } else { "window" }, scale));
        }
        if let Some(x) =
            r.x.checked_sub(gap)?
                .checked_sub(width)
                .filter(|x| *x >= p.x)
        {
            return Some((x, y, if points_here { "right" } else { "window" }, scale));
        }
        // The current renderer only draws side arrows. Vertical positions
        // therefore use the existing non-directional presentation.
        let x = center_x.saturating_sub(width / 2).clamp(p.x, max_x);
        if let Some(y) = base.checked_add(gap).filter(|y| *y <= max_y) {
            return Some((x, y, "window", scale));
        }
        let y = r.y.checked_sub(gap)?.checked_sub(height)?;
        (y >= p.y).then_some((x, y, "window", scale))
    };
    let mut fallback = fit(p.scale);
    if !compact
        || anchor.is_none()
        || p.scale <= 1.
        || matches!(fallback, Some((_, _, "left" | "right", _)))
    {
        return fallback;
    }
    // An action requires a side arrow. A full-size vertical placement must
    // not mask a slightly smaller side placement that fits on this monitor.
    // Keep the largest vertical option for passive hints if no arrow fits.
    for step in 1..=6 {
        let scale = (p.scale * (1. - step as f64 * 0.05)).max(1.);
        let choice = fit(scale);
        if matches!(choice, Some((_, _, "left" | "right", _))) {
            return choice;
        }
        fallback = fallback.or(choice);
        if scale == 1. {
            break;
        }
    }
    fallback
}

#[cfg(test)]
mod placement_tests {
    use super::*;

    fn area(width: i32, height: i32, scale: f64) -> Placement {
        Placement {
            x: -width,
            y: -300,
            width,
            height,
            scale,
            generation: Some([7; 32]),
        }
    }

    fn panel(p: Placement, r: Rect) -> (Rect, &'static str, f64) {
        let (x, y, side, scale) = location(p, Some(r), true).unwrap();
        let rect = Rect {
            x,
            y,
            width: (WIDTH * scale).ceil() as i32,
            height: (HEIGHT * scale).ceil() as i32,
        };
        assert!(contains(p, rect));
        assert!(
            rect.x + rect.width <= r.x
                || rect.y + rect.height <= r.y
                || rect.x >= r.x + r.width
                || rect.y >= r.y + r.height
        );
        assert!(scale >= 1. && scale <= p.scale);
        (rect, side, scale)
    }

    #[test]
    fn small_work_areas_never_reuse_the_corner_under_a_centered_target() {
        for (width, height) in [
            (1280, 720),
            (1366, 768),
            (1440, 900),
            (1920, 1080),
            (2560, 1440),
            (3840, 2160),
        ] {
            for scale in [1., 1.25, 1.5, 1.75, 2., 2.5] {
                let mut p = area(width, height - (40. * scale) as i32, scale);
                for origin in [-width, 0] {
                    p.x = origin;
                    for host_width in [width, (380. * scale) as i32] {
                        let w = (64. * scale).round() as i32;
                        let h = (26. * scale).round() as i32;
                        for x in [0, (host_width - w) / 2, host_width - w] {
                            for y in [0, (p.height - h) / 2, p.height - h] {
                                panel(
                                    p,
                                    Rect {
                                        x: p.x + x,
                                        y: p.y + y,
                                        width: w,
                                        height: h,
                                    },
                                );
                            }
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn compact_side_arrow_beats_a_full_vertical_slot_for_automatic_guidance() {
        let mut p = area(1000, 850, 1.5);
        for x in [-1000, 0] {
            p.x = x;
            let target = Rect {
                x: x + 420,
                y: p.y + 375,
                width: 160,
                height: 100,
            };
            assert_eq!(location(p, Some(target), false).unwrap().2, "window");
            let (overlay, side, scale) = panel(p, target);
            assert_eq!(side, "left");
            assert!((scale - 1.35).abs() < 0.001);
            assert!(overlay.x >= target.x + target.width);
        }
    }

    #[test]
    fn prefer_full_size_then_shrink_or_decline_an_impossible_layout() {
        let p = area(1280, 620, 2.5);
        let r = Rect {
            x: -720,
            y: -23,
            width: 160,
            height: 65,
        };
        assert!(location(p, Some(r), false).is_none());
        let (_, side, scale) = panel(p, r);
        assert!(scale < p.scale && scale >= 1.75);
        assert_eq!(side, "left");
        let p = area(550, 800, 1.);
        for (dy, above) in [(0, false), (780, true)] {
            let r = Rect {
                x: -331,
                y: p.y + dy,
                width: 106,
                height: 20,
            };
            let (b, side, scale) = panel(p, r);
            assert_eq!((side, scale), ("window", 1.));
            assert_eq!(b.y < r.y, above);
        }
        assert!(location(
            p,
            Some(Rect {
                x: p.x,
                y: p.y,
                width: p.width,
                height: p.height
            }),
            true
        )
        .is_none());
        assert!(location(area(260, 120, 1.), None, true).is_none());
        let r = Rect {
            x: -40,
            y: -215,
            width: 120,
            height: 60,
        };
        assert_eq!(panel(p, r).1, "window");
    }
}
