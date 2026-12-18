//! Only this module owns HWNDs. Its Win32 calls render our own UI. The
//! external HWND is used solely as the owner of a non-activating popup.
use super::{
    coach,
    paint::{self, px, Canvas},
    Action, Mode, Page, Placement, Rect, Update,
};
use super::{
    diagnostics::{self, Stage},
    marker::Marker,
};
use std::{
    cell::RefCell,
    ptr::{null, null_mut},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{Receiver, Sender},
        Arc,
    },
    time::{Duration, Instant},
};
use windows_sys::Win32::{
    Foundation::*,
    Graphics::Gdi::*,
    System::LibraryLoader::GetModuleHandleW,
    UI::{
        HiDpi::*,
        Input::KeyboardAndMouse::{GetCapture, ReleaseCapture, SetCapture},
        WindowsAndMessaging::*,
    },
};

const CLASS: *const u16 = windows_sys::core::w!("DccBuddyNativeGuide");
const TEST: *const u16 = windows_sys::core::w!("DccBuddyNativeHost");
struct View {
    marker: Marker,
    pressed: Option<Control>,
    redraw_marker: bool,
    page: Page,
    side: &'static str,
    offset: i32,
    scale: f64,
    clicked: Option<Action>,
    active: bool,
    shown: bool,
    minimized: bool,
    dirty: bool,
    right: bool,
    printed: bool,
    fixture_banner: Option<&'static str>,
    paint_count: u64,
    cue_active: bool,
    started: Instant,
}
thread_local! {
    static UI:RefCell<View>=RefCell::new(View{
        marker:Marker::default(),pressed:None,redraw_marker:false,page:Page::waiting(),side:"window",offset:76,scale:1.,clicked:None,
        active:false,shown:false,minimized:false,dirty:true,right:false,printed:false,fixture_banner:None,paint_count:0,cue_active:false,started:Instant::now()
    });
}
fn trace(event: &str) {
    let elapsed = UI.with(|s| s.borrow().started.elapsed().as_millis());
    if matches!(
        std::env::args_os()
            .nth(1)
            .as_deref()
            .and_then(|v| v.to_str()),
        Some("--native-coach-fixture" | "--native-coach-flow")
    ) && !diagnostics::enabled()
    {
        println!("guide {event} elapsed_ms={elapsed}");
    }
}

// Receive only this bubble's own mouse messages. Never install global hooks
// or read the cursor, input queue, or any other application's client area.
unsafe fn release_owned(own: HWND) {
    if GetCapture() == own {
        ReleaseCapture();
    }
}

unsafe fn discard_marker(own: HWND) {
    UI.with(|s| {
        let mut v = s.borrow_mut();
        v.marker.clear();
        v.redraw_marker = false;
        v.pressed = None;
    });
    release_owned(own);
}

unsafe fn desktop_point(own: HWND, l: LPARAM) -> Option<POINT> {
    let mut p = POINT {
        x: l as i16 as i32,
        y: (l >> 16) as i16 as i32,
    };
    (ClientToScreen(own, &mut p) != 0).then_some(p)
}

#[derive(PartialEq, Copy, Clone)]
enum Control {
    Resume,
    Exit,
    Proceed,
    Locate,
}

fn hit(v: &View, l: LPARAM) -> Option<Control> {
    let x = (l as i16 as f64 / v.scale) as i32;
    let y = ((l >> 16) as i16 as f64 / v.scale) as i32;
    let r = if v.side == "right" { 277 } else { 288 };
    if (r - 38..r).contains(&x) && (0..40).contains(&y) {
        return Some(Control::Exit);
    }
    if v.page.mode == Mode::CanResume && (143..236).contains(&x) && (5..30).contains(&y) {
        return Some(Control::Resume);
    }
    if !(110..142).contains(&y) {
        return None;
    }
    if (141..r - 14).contains(&x) && !v.page.primary.is_empty() {
        return Some(
            if matches!(
                v.page.mode,
                Mode::Stopped | Mode::AutoStart | Mode::Navigating
            ) {
                Control::Exit
            } else {
                Control::Proceed
            },
        );
    }
    if (14..134).contains(&x) && !v.page.secondary.is_empty() {
        return Some(Control::Locate);
    }
    None
}

unsafe fn begin_drag(own: HWND, l: LPARAM) {
    let local = (l as i16 as i32, (l >> 16) as i16 as i32);
    let eligible = UI.with(|s| {
        let mut v = s.borrow_mut();
        v.pressed = hit(&v, l);
        if !Marker::available(&v.page) {
            return false;
        }
        let [left, top, right, bottom] = super::marker::HANDLE.map(|n| px(n, v.scale));
        (left..right).contains(&local.0) && (top..bottom).contains(&local.1)
    });
    if !eligible {
        return;
    }
    let Some(p) = desktop_point(own, l) else {
        return;
    };
    let started = UI.with(|s| {
        let mut v = s.borrow_mut();
        let page = v.page.clone();
        let scale = v.scale;
        v.pressed = None;
        v.marker.begin(&page, local, (p.x, p.y), scale)
    });
    if started {
        SetCapture(own);
        if GetCapture() != own {
            UI.with(|s| s.borrow_mut().marker.cancel());
        }
    }
}

unsafe fn move_drag(own: HWND, l: LPARAM, w: WPARAM) {
    let drag = UI.with(|s| s.borrow().marker.drag());
    let Some(drag) = drag else { return };
    if w & 1 == 0 || GetCapture() != own {
        release_owned(own);
        return;
    }
    let Some(p) = desktop_point(own, l) else {
        return;
    };
    if !UI.with(|s| s.borrow().marker.inside(p.x, p.y)) {
        release_owned(own);
        return;
    }
    // Follow the user's drag with our non-activating window. Windows limits
    // capture on background windows to their own visible surface.
    SetWindowPos(
        own,
        null_mut(),
        p.x.saturating_sub(drag.offset.0),
        p.y.saturating_sub(drag.offset.1),
        0,
        0,
        SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOZORDER | SWP_NOOWNERZORDER,
    );
}

unsafe fn end_drag(own: HWND, l: LPARAM) -> bool {
    if !UI.with(|s| s.borrow().marker.drag().is_some()) {
        return false;
    }
    let end = if GetCapture() == own {
        desktop_point(own, l)
    } else {
        None
    };
    let saved = UI.with(|s| {
        let mut v = s.borrow_mut();
        v.redraw_marker = true;
        if let Some(point) = end {
            v.marker.end((point.x, point.y))
        } else {
            v.marker.cancel();
            false
        }
    });
    release_owned(own);
    if saved {
        diagnostics::record(Stage::Marked);
    }
    true
}

// Windows invokes these callbacks on the thread owning our registered classes.
// Never hold a mutable RefCell borrow across a reentrant window operation.
unsafe extern "system" fn bubble_proc(hwnd: HWND, msg: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    match msg {
        WM_MOUSEACTIVATE => return MA_NOACTIVATE as isize,
        WM_ERASEBKGND => return 1,
        WM_PAINT => {
            let mut ps = PAINTSTRUCT::default();
            let dc = BeginPaint(hwnd, &mut ps);
            let (page, side, offset, scale, printed, marked) = UI.with(|s| {
                let mut v = s.borrow_mut();
                let prev = v.printed;
                v.printed = true;
                (
                    v.page.clone(),
                    v.side,
                    v.offset,
                    v.scale,
                    prev,
                    v.marker.point().is_some(),
                )
            });
            if !dc.is_null() {
                let page = if side == "window" {
                    page.without_anchor()
                } else {
                    page
                };
                Canvas { dc, scale }.bubble(&page, side, offset, marked);
            }
            // A queued update, covered layout, or unpainted window is not a cue.
            if EndPaint(hwnd, &ps) != 0
                && !dc.is_null()
                && IsWindowVisible(hwnd) != 0
                && ps.rcPaint.right > ps.rcPaint.left
                && ps.rcPaint.bottom > ps.rcPaint.top
            {
                UI.with(|s| {
                    let mut v = s.borrow_mut();
                    v.paint_count = v.paint_count.wrapping_add(1);
                });
            }
            if !printed {
                trace("first paint")
            }
            return 0;
        }
        WM_LBUTTONDOWN => {
            // Pressing exit invalidates a pending action immediately, even if
            // the release is later dragged outside the bubble.
            let cancel_now = UI.with(|s| {
                let mut v = s.borrow_mut();
                if hit(&v, l) != Some(Control::Exit) {
                    return false;
                }
                v.cue_active = false;
                matches!(v.page.mode, Mode::AutoStart | Mode::Navigating)
            });
            if cancel_now {
                PostQuitMessage(0);
                return 0;
            }
            begin_drag(hwnd, l);
            return 0;
        }
        WM_MOUSEMOVE => {
            move_drag(hwnd, l, w);
            return 0;
        }
        WM_DPICHANGED => {
            discard_marker(hwnd);
            UI.with(|s| {
                let mut v = s.borrow_mut();
                v.side = "window";
                v.cue_active = false;
            });
        }
        WM_CANCELMODE | WM_CAPTURECHANGED => {
            UI.with(|s| {
                let mut v = s.borrow_mut();
                v.cue_active = false;
                if v.marker.cancel() {
                    v.redraw_marker = true;
                }
                v.pressed = None;
            });
            if msg == WM_CANCELMODE {
                release_owned(hwnd);
            }
        }
        WM_LBUTTONUP => {
            if end_drag(hwnd, l) {
                return 0;
            }
            let close = UI.with(|s| {
                let mut v = s.borrow_mut();
                let pressed = v.pressed.take();
                if pressed != hit(&v, l) {
                    return false;
                }
                match pressed {
                    Some(Control::Exit) => return true,
                    Some(Control::Resume) => v.clicked = Some(Action::Resume),
                    Some(Control::Proceed) => v.clicked = Some(v.page.primary_action()),
                    Some(Control::Locate) => v.clicked = Some(Action::Locate),
                    None => {}
                }
                false
            });
            if close {
                PostQuitMessage(0);
            }
            return 0;
        }
        WM_DESTROY => {
            discard_marker(hwnd);
            PostQuitMessage(0);
            return 0;
        }
        WM_SHOWWINDOW => {
            if w == 0 {
                UI.with(|s| s.borrow_mut().cue_active = false);
                discard_marker(hwnd)
            }
            trace(if w != 0 {
                "popup shown"
            } else {
                "popup hidden"
            });
        }
        _ => {}
    }
    DefWindowProcW(hwnd, msg, w, l)
}

// Fixed, account-free test host. This callback receives only our own layout
// and lifecycle messages. It is never installed on another application's UI.
unsafe extern "system" fn host_proc(hwnd: HWND, msg: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    match msg {
        WM_ERASEBKGND => return 1,
        WM_PAINT => {
            let mut ps = PAINTSTRUCT::default();
            let dc = BeginPaint(hwnd, &mut ps);
            let mut r = RECT::default();
            GetClientRect(hwnd, &mut r);
            let scale = dpi(hwnd);
            if !dc.is_null() {
                Canvas { dc, scale }.fixture(
                    (r.right as f64 / scale) as i32,
                    (r.bottom as f64 / scale) as i32,
                    UI.with(|s| s.borrow().fixture_banner),
                );
            }
            EndPaint(hwnd, &ps);
            return 0;
        }
        WM_MOVE | WM_SIZE | WM_SHOWWINDOW | WM_ACTIVATE | WM_DPICHANGED => {
            UI.with(|s| {
                let mut v = s.borrow_mut();
                v.dirty = true;
                match msg {
                    WM_SHOWWINDOW => v.shown = w != 0,
                    WM_SIZE => v.minimized = w == SIZE_MINIMIZED as usize,
                    WM_ACTIVATE => v.active = w & 0xffff != WA_INACTIVE as usize,
                    _ => {}
                }
            });
            if msg == WM_DPICHANGED && l != 0 {
                let r = *(l as *const RECT);
                SetWindowPos(
                    hwnd,
                    null_mut(),
                    r.left,
                    r.top,
                    r.right - r.left,
                    r.bottom - r.top,
                    SWP_NOZORDER | SWP_NOACTIVATE,
                );
            }
            if msg == WM_SIZE {
                trace(if w == SIZE_MINIMIZED as usize {
                    "fixture minimized"
                } else {
                    "fixture sized"
                })
            }
        }
        WM_CLOSE => {
            PostQuitMessage(0);
            return 0;
        }
        WM_DESTROY => {
            PostQuitMessage(0);
            return 0;
        }
        _ => {}
    }
    DefWindowProcW(hwnd, msg, w, l)
}

unsafe fn dpi(own: HWND) -> f64 {
    (GetDpiForWindow(own) as f64 / 96.).clamp(1., 4.)
}

unsafe fn register(class: *const u16, proc: WNDPROC, instance: HINSTANCE) -> Result<(), ()> {
    let spec = WNDCLASSW {
        lpfnWndProc: proc,
        hInstance: instance,
        lpszClassName: class,
        hCursor: LoadCursorW(null_mut(), IDC_ARROW),
        style: CS_HREDRAW | CS_VREDRAW,
        ..Default::default()
    };
    if RegisterClassW(&spec) == 0 && GetLastError() != ERROR_CLASS_ALREADY_EXISTS {
        return Err(());
    }
    Ok(())
}

fn clip(mut p: Placement, work: RECT) -> Option<Placement> {
    let x = p.x.max(work.left);
    let y = p.y.max(work.top);
    let right = p.x.saturating_add(p.width).min(work.right);
    let bottom = p.y.saturating_add(p.height).min(work.bottom);
    if x >= right || y >= bottom {
        return None;
    }
    p.x = x;
    p.y = y;
    p.width = right - x;
    p.height = bottom - y;
    Some(p)
}

unsafe fn area(r: RECT) -> Option<RECT> {
    let mut m = MONITORINFO {
        cbSize: std::mem::size_of::<MONITORINFO>() as u32,
        ..Default::default()
    };
    (GetMonitorInfoW(MonitorFromRect(&r, MONITOR_DEFAULTTONEAREST), &mut m) != 0)
        .then_some(m.rcWork)
}

/// True only when a safe rectangle was actually assigned to the bubble.
unsafe fn position(own: HWND, p: Placement, anchor: Option<Rect>) -> Result<bool, ()> {
    if anchor.is_some_and(|r| !coach::contains(p, r)) {
        ShowWindow(own, SW_HIDE);
        diagnostics::record(Stage::Hidden);
        return Ok(false);
    }
    let host = RECT {
        left: p.x,
        top: p.y,
        right: p.x.saturating_add(p.width),
        bottom: p.y.saturating_add(p.height),
    };
    let search = anchor
        .map(|r| {
            let x = r.x.saturating_add(r.width / 2);
            let y = r.y.saturating_add(r.height / 2);
            RECT {
                left: x,
                top: y,
                right: x.saturating_add(1),
                bottom: y.saturating_add(1),
            }
        })
        .unwrap_or(host);
    let work = area(search).ok_or(())?;
    let Some(mut p) = clip(p, work) else {
        ShowWindow(own, SW_HIDE);
        diagnostics::record(Stage::Hidden);
        return Ok(false);
    };
    let mut dx = 0;
    let mut dy = 0;
    if GetDpiForMonitor(
        MonitorFromRect(&search, MONITOR_DEFAULTTONEAREST),
        MDT_EFFECTIVE_DPI,
        &mut dx,
        &mut dy,
    ) >= 0
        && dx > 0
    {
        p.scale = (dx as f64 / 96.).clamp(1., 4.);
    }
    if anchor.is_some() && (p.width < px(460, p.scale) || p.height < px(190, p.scale)) {
        // Prefer an arrow inside the owner. Only a passive hint may end
        // up using space elsewhere on its monitor.
        if !matches!(
            coach::location(p, anchor, true),
            Some((_, _, "left" | "right", _))
        ) {
            p.x = work.left;
            p.y = work.top;
            p.width = work.right - work.left;
            p.height = work.bottom - work.top;
        }
    }
    let layout = coach::location(p, anchor, true).or_else(|| {
        // A clipped or unusually small host can leave no valid side at all.
        // Only the anchor monitor's work area is allowed as an alternative.
        coach::location(
            Placement {
                x: work.left,
                y: work.top,
                width: work.right.saturating_sub(work.left),
                height: work.bottom.saturating_sub(work.top),
                ..p
            },
            anchor,
            true,
        )
    });
    // Reset the local paint state even when the previous arrow must be hidden.
    let (x, y, side, scale) = layout.unwrap_or((p.x, p.y, "window", p.scale));
    p.scale = scale;
    let w = px(coach::WIDTH as i32, p.scale);
    let h = px(coach::HEIGHT as i32, p.scale);
    let offset = anchor.map_or(76, |a| {
        (((a.y as f64 + a.height as f64 / 2. - y as f64) / p.scale).round() as i32).clamp(14, 138)
    });
    UI.with(|s| {
        let mut v = s.borrow_mut();
        v.scale = p.scale;
        v.side = side;
        v.offset = offset;
    });
    if layout.is_none() {
        discard_marker(own);
        ShowWindow(own, SW_HIDE);
        diagnostics::record(Stage::Hidden);
        trace("bubble hidden: no safe placement");
        return Ok(false);
    }
    paint::shape(own, p.scale, side, offset);
    if SetWindowPos(
        own,
        HWND_TOP,
        x,
        y,
        w,
        h,
        SWP_NOACTIVATE | SWP_NOOWNERZORDER | SWP_SHOWWINDOW,
    ) == 0
    {
        return Err(());
    }
    InvalidateRect(own, null(), 0);
    UpdateWindow(own);
    trace(match side {
        "left" => "arrow left",
        "right" => "arrow right",
        _ => "edge hint",
    });
    Ok(true)
}

/// Check the rectangle of our own painted cue, including the arrow. A
/// passive hint can use spare screen space. An automatic action cannot.
fn exact_cue(frame: Placement, target: Rect, bubble: Rect, side: &str, tip_y: i32) -> bool {
    if !coach::contains(frame, bubble) || !coach::contains(frame, target) {
        return false;
    }
    let aligned = match side {
        "left" => bubble.x >= target.x.saturating_add(target.width),
        "right" => bubble.x.saturating_add(bubble.width) <= target.x,
        _ => false,
    };
    aligned && (target.y..target.y.saturating_add(target.height)).contains(&tip_y)
}

unsafe fn render_receipt(
    own: HWND,
    frame: Placement,
    cue: super::native_surface::automatic::Cue,
) -> Result<u64, &'static str> {
    use super::native_surface::automatic::Cue;
    let handle = own as usize as u64;
    match cue {
        Cue::Hold(_) | Cue::Offer(..) | Cue::AwaitOffer(..) | Cue::CloseOffer(_) => {
            return Err("protocol")
        }
        Cue::Workspace(rect) | Cue::Point(rect) => {
            let step = usize::from(matches!(cue, Cue::Point(_)));
            let old = UI.with(|s| {
                let mut v = s.borrow_mut();
                v.cue_active = false;
                v.page = Page::step(step, Mode::Navigating);
                if v.fixture_banner.is_some() {
                    v.page.title = "智能机器人 · 测试".into();
                    v.page.body = "仅检查指向与撤下，不点击。\n未连接真实账号。".into();
                }
                diagnostics::page(&v.page);
                v.paint_count
            });
            if !position(own, frame, Some(rect)).map_err(|_| "cueUnavailable")?
                || IsWindowVisible(own) == 0
                || IsIconic(own) != 0
            {
                return Err("cueUnavailable");
            }
            let mut bounds = RECT::default();
            if GetWindowRect(own, &mut bounds) == 0 {
                return Err("cueUnavailable");
            }
            let bubble = Rect {
                x: bounds.left,
                y: bounds.top,
                width: bounds.right.saturating_sub(bounds.left),
                height: bounds.bottom.saturating_sub(bounds.top),
            };
            let painted = UI.with(|s| {
                let mut v = s.borrow_mut();
                let tip_y = bubble.y.saturating_add(px(v.offset, v.scale));
                v.cue_active = v.paint_count != old
                    && exact_cue(frame, rect, bubble, v.side, tip_y)
                    && v.pressed.is_none()
                    && v.page.mode == Mode::Navigating;
                v.cue_active
            });
            if !painted {
                return Err("cueUnavailable");
            }
        }
        Cue::Clear | Cue::Withdraw(_) => {
            if let Cue::Withdraw(expected) = cue {
                if expected != handle
                    || IsWindowVisible(own) == 0
                    || IsIconic(own) != 0
                    || !UI.with(|s| s.borrow().cue_active)
                {
                    return Err("cueUnavailable");
                }
            }
            UI.with(|s| s.borrow_mut().cue_active = false);
            discard_marker(own);
            ShowWindow(own, SW_HIDE);
            if IsWindowVisible(own) != 0 {
                return Err("cueUnavailable");
            }
        }
    }
    Ok(handle)
}

unsafe fn standalone(own: HWND) -> Result<(), ()> {
    let area = area(RECT::default()).ok_or(())?;
    let scale = dpi(own);
    let w = px(288, scale);
    let h = px(152, scale);
    let x = (area.left + area.right - w) / 2;
    let y = (area.top + area.bottom - h) / 2;
    UI.with(|s| {
        let mut v = s.borrow_mut();
        v.side = "window";
        v.scale = scale;
    });
    paint::shape(own, scale, "window", 76);
    if SetWindowPos(
        own,
        HWND_TOP,
        x,
        y,
        w,
        h,
        SWP_NOACTIVATE | SWP_NOOWNERZORDER | SWP_SHOWWINDOW,
    ) == 0
    {
        return Err(());
    }
    InvalidateRect(own, null(), 0);
    UpdateWindow(own);
    Ok(())
}

// No foreign HWND can reach this function: host is created in run() below.
unsafe fn layout_fixture(host: HWND, own: HWND) -> Result<(), ()> {
    let (active, right) = UI.with(|s| {
        let mut v = s.borrow_mut();
        v.dirty = false;
        (v.shown && v.active && !v.minimized, v.right)
    });
    if !active {
        ShowWindow(own, SW_HIDE);
        trace("fixture bubble hidden");
        return Ok(());
    }
    let (p, rect) = fixture_geometry(host, right)?;
    if position(own, p, Some(rect))? {
        trace("fixture bubble displayed")
    }
    Ok(())
}

unsafe fn fixture_geometry(host: HWND, right: bool) -> Result<(Placement, Rect), ()> {
    let mut bounds = RECT::default();
    let mut point = POINT::default();
    if GetClientRect(host, &mut bounds) == 0 || ClientToScreen(host, &mut point) == 0 {
        return Err(());
    }
    let scale = dpi(host);
    let p = Placement {
        x: point.x,
        y: point.y,
        width: bounds.right,
        height: bounds.bottom,
        generation: None,
        scale,
    };
    // Match the exact logical-to-physical rounding of Canvas::fixture.
    let width = (p.width as f64 / scale) as i32;
    let height = (p.height as f64 / scale) as i32;
    let cx = if right { width * 4 / 5 } else { width / 5 };
    let cy = height / 2;
    Ok((
        p,
        Rect {
            x: p.x + px(cx - 64, scale),
            y: p.y + px(cy - 24, scale),
            width: px(cx + 64, scale) - px(cx - 64, scale),
            height: px(cy + 24, scale) - px(cy - 24, scale),
        },
    ))
}

#[cfg(debug_assertions)]
unsafe fn advance_fixture(
    host: HWND,
    own: HWND,
    flow: &mut super::fixture_flow::Flow,
) -> Result<bool, ()> {
    use super::fixture_flow::State;
    let active = UI.with(|s| {
        let v = s.borrow();
        v.shown && v.active && !v.minimized
    });
    let current = if active {
        Some(fixture_geometry(host, true)?)
    } else {
        None
    };
    let prior = flow.state;
    let next = flow.tick(Instant::now(), current, |cue| {
        let (frame, _) = current.ok_or(())?;
        let before = Watch::after_request(&cue);
        let handle = render_receipt(own, frame, cue).map_err(|_| ())?;
        let visible = IsWindowVisible(own) != 0;
        if (before == Watch::Visible) != visible {
            return Err(());
        }
        Ok(handle)
    })?;
    if next != prior {
        trace(match next {
            State::Looking => "synthetic lookup concealed",
            State::Painted => "synthetic arrow painted",
            State::Private => "synthetic arrow withdrawn private pending",
            State::Stopped => "synthetic host stopped",
            State::Waiting => return Err(()),
        });
        if next == State::Painted {
            flow.painted_at(Instant::now());
        }
        UI.with(|s| s.borrow_mut().fixture_banner = Some(next.label()));
        InvalidateRect(host, null(), 0);
        UpdateWindow(host);
    }
    Ok(next == State::Stopped)
}

/// Only visible guidance depends on a metadata heartbeat. A clear command
/// is deliberate suppression during observation, not a dropped heartbeat.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Watch {
    Concealed,
    Visible,
    Stale,
}
impl Watch {
    fn after_request(cue: &super::native_surface::automatic::Cue) -> Self {
        use super::native_surface::automatic::Cue;
        if matches!(cue, Cue::Point(_) | Cue::Workspace(_) | Cue::Offer(..)) {
            Self::Visible
        } else {
            Self::Concealed
        }
    }
    fn timed_out(self, elapsed: Duration) -> bool {
        self == Self::Visible && elapsed > Duration::from_millis(900)
    }
}

pub(super) fn run(
    fixture: bool,
    started: Instant,
    commands: Sender<Action>,
    events: Receiver<Update>,
    cancel: Arc<AtomicBool>,
    worker: impl FnOnce(Arc<AtomicBool>) -> Option<std::thread::JoinHandle<()>>,
) -> Result<(), ()> {
    // SAFETY: windows, brushes and contexts are owned by this thread. Host
    // geometry comes exclusively from DCC-CUA or the private fixture callback.
    unsafe {
        let prior_dpi = SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        let instance = GetModuleHandleW(null());
        UI.with(|s| {
            let mut v = s.borrow_mut();
            v.started = started;
            if fixture {
                v.page = Page::fixture()
            }
        });
        #[cfg(debug_assertions)]
        let mut flow = if fixture
            && std::env::args_os().nth(1).as_deref()
                == Some(std::ffi::OsStr::new("--native-coach-flow"))
        {
            let flow = super::fixture_flow::Flow::new(started)?;
            UI.with(|s| s.borrow_mut().fixture_banner = Some(flow.state.label()));
            Some(flow)
        } else {
            None
        };
        register(CLASS, Some(bubble_proc), instance)?;
        let host = if fixture {
            register(TEST, Some(host_proc), instance)?;
            let h = CreateWindowExW(
                0,
                TEST,
                windows_sys::core::w!("DCC Buddy · 小 C 原生窗口测试"),
                WS_OVERLAPPEDWINDOW,
                CW_USEDEFAULT,
                CW_USEDEFAULT,
                1100,
                720,
                null_mut(),
                null_mut(),
                instance,
                null(),
            );
            if h.is_null() {
                return Err(());
            }
            h
        } else {
            null_mut()
        };
        let own = CreateWindowExW(
            WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW,
            CLASS,
            windows_sys::core::w!("DCC Buddy · 小 C"),
            WS_POPUP,
            0,
            0,
            288,
            152,
            host,
            null_mut(),
            instance,
            null(),
        );
        if own.is_null() {
            return Err(());
        }
        if fixture && !diagnostics::enabled() {
            println!(
                "native pid={} host={} bubble={}",
                std::process::id(),
                host as usize,
                own as usize
            );
        }
        if fixture {
            ShowWindow(host, SW_SHOWNOACTIVATE);
            UpdateWindow(host);
            trace("fixture ready");
        } else {
            standalone(own)?
        }
        let thread = worker(cancel.clone());
        let timer = SetTimer(own, 1, 50, None);
        let mut msg = MSG::default();
        let mut attached = false;
        let mut owner = None;
        let mut selector: Option<super::selector::Overlay> = None;
        let mut proposal: Option<super::consent::Overlay> = None;
        let mut proposal_error: Option<&'static str> = None;
        let mut expired_button = None;
        let mut last = Instant::now();
        let mut watch = Watch::Concealed;
        let mut closed = false;
        let mut last_press: Option<Instant> = None;
        let result = (|| -> Result<(), ()> {
            if timer == 0 {
                return Err(());
            }
            while GetMessageW(&mut msg, null_mut(), 0, 0) > 0 {
                TranslateMessage(&msg);
                DispatchMessageW(&msg);
                if started.elapsed() > Duration::from_secs(900) {
                    diagnostics::record(Stage::Expired);
                    break;
                }
                if cancel.load(Ordering::Acquire) {
                    break;
                }
                let redraw = UI.with(|s| {
                    let mut v = s.borrow_mut();
                    if !std::mem::take(&mut v.redraw_marker) {
                        return None;
                    }
                    v.marker.frame().map(|p| (p, v.marker.point()))
                });
                if let Some((p, mark)) = redraw {
                    if attached && watch == Watch::Visible && !watch.timed_out(last.elapsed()) {
                        position(own, p, mark)?;
                    }
                }
                if let Some(active) = proposal.as_mut() {
                    if let Err(code) = active.tick() {
                        if code == "autoExpired" {
                            // Remember only that this HWND has already gone.
                            // This cannot stand in for the provider's receipt.
                            expired_button = Some(active.hwnd());
                            watch = Watch::Concealed;
                        }
                        proposal_error = Some(code);
                        proposal = None;
                    }
                }
                if let Some(active) = selector.as_mut() {
                    if last.elapsed() > Duration::from_millis(900) {
                        active.abort();
                    }
                    if active.tick() {
                        selector = None;
                    }
                }
                let clicked = UI.with(|s| s.borrow_mut().clicked.take());
                if let Some(action) = clicked {
                    if last_press.is_some_and(|t| t.elapsed() < Duration::from_millis(400)) {
                        continue;
                    }
                    last_press = Some(Instant::now());
                    discard_marker(own);
                    if fixture {
                        UI.with(|s| {
                            let mut v = s.borrow_mut();
                            v.right = !v.right;
                            v.page.title = if v.right {
                                "智能机器人"
                            } else {
                                "工作台"
                            }
                            .into();
                            v.dirty = true;
                        });
                    } else {
                        UI.with(|s| {
                            let mut v = s.borrow_mut();
                            v.page = Page::waiting();
                        });
                        InvalidateRect(own, null(), 0);
                        if commands.send(action).is_err() {
                            break;
                        }
                    }
                }
                if fixture {
                    #[cfg(debug_assertions)]
                    if let Some(current) = flow.as_mut() {
                        if advance_fixture(host, own, current)? {
                            break;
                        }
                        continue;
                    }
                    if UI.with(|s| s.borrow().dirty) {
                        layout_fixture(host, own)?
                    }
                    continue;
                }
                for event in events.try_iter() {
                    match event {
                        Update::Arm(page, reply) => {
                            if attached || page.mode != Mode::AutoStart || reply.is_closed() {
                                let _ = reply.send(false);
                                continue;
                            }
                            diagnostics::page(&page);
                            let before = UI.with(|s| {
                                let mut v = s.borrow_mut();
                                v.page = page;
                                v.paint_count
                            });
                            standalone(own)?;
                            let ready = IsWindowVisible(own) != 0
                                && IsIconic(own) == 0
                                && UI.with(|s| s.borrow().paint_count != before);
                            let _ = reply.send(ready);
                        }
                        Update::Present(request) => {
                            let requested = Watch::after_request(&request.cue);
                            let result = if !attached
                                || owner != Some(request.owner)
                                || selector.is_some()
                                || cancel.load(Ordering::Acquire)
                                || request.reply.is_closed()
                            {
                                Err("interrupted")
                            } else {
                                use super::native_surface::automatic::Cue;
                                match request.cue {
                                    Cue::Offer(area, deadline)
                                        if proposal.is_none() && proposal_error.is_none() =>
                                    {
                                        discard_marker(own);
                                        ShowWindow(own, SW_HIDE);
                                        super::consent::Overlay::show(
                                            request.owner,
                                            request.frame,
                                            area,
                                            deadline,
                                        )
                                        .and_then(
                                            |overlay| {
                                                let handle = overlay.hwnd();
                                                if handle == 0
                                                    || handle == request.owner
                                                    || handle == own as usize as u64
                                                {
                                                    return Err("cueUnavailable");
                                                }
                                                proposal = Some(overlay);
                                                Ok(handle)
                                            },
                                        )
                                    }
                                    Cue::CloseOffer(expected) => {
                                        let old = proposal.take();
                                        let exact =
                                            old.as_ref().is_some_and(|a| a.hwnd() == expected);
                                        drop(old);
                                        if exact
                                            || (proposal_error == Some("autoExpired")
                                                && expired_button.take() == Some(expected))
                                        {
                                            proposal_error = None;
                                            Ok(expected)
                                        } else {
                                            Err(proposal_error.take().unwrap_or("cueUnavailable"))
                                        }
                                    }
                                    _ if proposal.is_some() || proposal_error.is_some() => {
                                        Err("interrupted")
                                    }
                                    other => render_receipt(own, request.frame, other),
                                }
                            };
                            last = Instant::now();
                            watch = if result.is_ok() {
                                requested
                            } else {
                                Watch::Concealed
                            };
                            let _ = request.reply.send(result);
                        }
                        Update::Select(prompt) => {
                            if !attached
                                || owner != Some(prompt.owner)
                                || selector.is_some()
                                || proposal.is_some()
                            {
                                return Err(());
                            }
                            discard_marker(own);
                            ShowWindow(own, SW_HIDE);
                            last = Instant::now();
                            watch = Watch::Visible;
                            selector = Some(super::selector::Overlay::show(prompt)?);
                        }
                        Update::Page(page) => {
                            if UI.with(|s| {
                                let v = s.borrow();
                                v.page.mode != page.mode || v.page.step != page.step
                            }) {
                                discard_marker(own);
                            }
                            diagnostics::page(&page);
                            UI.with(|s| s.borrow_mut().page = page);
                            InvalidateRect(own, null(), 0);
                        }
                        Update::Bind(parent) => {
                            if parent == 0 {
                                return Err(());
                            }
                            ShowWindow(own, SW_HIDE);
                            SetLastError(0);
                            if SetWindowLongPtrW(own, GWLP_HWNDPARENT, parent as isize) == 0
                                && GetLastError() != 0
                            {
                                return Err(());
                            }
                            watch = Watch::Concealed;
                            owner = Some(parent);
                            attached = true;
                        }
                        Update::Frame(Some(p), rect) => {
                            proposal = None;
                            if let Some(mut active) = selector.take() {
                                active.abort()
                            }
                            last = Instant::now();
                            if watch == Watch::Stale {
                                diagnostics::record(Stage::Restored)
                            }
                            watch = Watch::Visible;
                            if attached {
                                let point = UI.with(|s| {
                                    let mut v = s.borrow_mut();
                                    let page = v.page.clone();
                                    v.marker.bind(&page, Some(p), rect);
                                    v.marker.point()
                                });
                                if UI.with(|s| s.borrow().marker.drag().is_none()) {
                                    release_owned(own)
                                }
                                if point.is_some() {
                                    diagnostics::record(Stage::Marked)
                                }
                                if !position(own, p, rect.or(point))? {
                                    watch = Watch::Concealed;
                                }
                            }
                        }
                        Update::Frame(None, _) => {
                            proposal = None;
                            if let Some(mut active) = selector.take() {
                                active.abort()
                            }
                            discard_marker(own);
                            diagnostics::record(Stage::Hidden);
                            ShowWindow(own, SW_HIDE);
                            watch = Watch::Stale;
                        }
                        Update::Heartbeat(p) => {
                            // Only a full new frame may re-show the bubble after selection.
                            // The provider must receive a clear, unobscured confirmed patch.
                            if watch == Watch::Stale
                                && attached
                                && selector.is_none()
                                && proposal.is_none()
                                && proposal_error.is_none()
                                && UI.with(|s| s.borrow().page.mode != Mode::AreaChoosing)
                            {
                                UI.with(|s| {
                                    let mut v = s.borrow_mut();
                                    v.page = v.page.without_anchor();
                                    let page = v.page.clone();
                                    v.marker.bind(&page, Some(p), None);
                                    diagnostics::record(Stage::Restored);
                                    diagnostics::page(&page);
                                });
                                watch = if position(own, p, None)? {
                                    Watch::Visible
                                } else {
                                    Watch::Concealed
                                };
                            }
                            last = Instant::now();
                        }
                        Update::Done => {
                            closed = true;
                            return Ok(());
                        }
                        Update::Detached(page) => {
                            proposal = None;
                            if let Some(mut active) = selector.take() {
                                active.abort()
                            }
                            discard_marker(own);
                            diagnostics::page(&page);
                            ShowWindow(own, SW_HIDE);
                            SetWindowLongPtrW(own, GWLP_HWNDPARENT, 0);
                            attached = false;
                            UI.with(|s| s.borrow_mut().page = page);
                            standalone(own)?;
                        }
                        Update::Finished(reason) => {
                            proposal = None;
                            if let Some(mut active) = selector.take() {
                                active.abort()
                            }
                            discard_marker(own);
                            diagnostics::record(Stage::failure(reason));
                            if attached {
                                ShowWindow(own, SW_HIDE);
                                SetWindowLongPtrW(own, GWLP_HWNDPARENT, 0);
                            }
                            attached = false;
                            UI.with(|s| s.borrow_mut().page = Page::error(reason));
                            standalone(own)?;
                            closed = true;
                        }
                    }
                }
                if !closed && attached && watch.timed_out(last.elapsed()) {
                    discard_marker(own);
                    diagnostics::record(Stage::Stale);
                    if proposal.take().is_some() {
                        proposal_error = Some("changed")
                    }
                    if let Some(mut active) = selector.take() {
                        active.abort()
                    }
                    ShowWindow(own, SW_HIDE);
                    watch = Watch::Stale;
                }
            }
            Ok(())
        })();
        if !closed && started.elapsed() <= Duration::from_secs(900) && !fixture {
            diagnostics::record(Stage::Cancelled);
        }
        cancel.store(true, Ordering::Release);
        drop(proposal);
        if let Some(mut active) = selector.take() {
            active.abort()
        }
        KillTimer(own, timer);
        DestroyWindow(own);
        if !host.is_null() {
            DestroyWindow(host);
        }
        // The quick guide and the normal Tauri loop may run successively on
        // the same thread. Do not leak our WM_DESTROY's quit signal into it.
        while PeekMessageW(&mut msg, null_mut(), WM_QUIT, WM_QUIT, PM_REMOVE) != 0 {}
        if !prior_dpi.is_null() {
            SetThreadDpiAwarenessContext(prior_dpi);
        }
        if let Some(t) = thread {
            let _ = t.join();
        }
        result
    }
}

#[test]
fn automatic_cues_cannot_cover_the_target_leave_the_host_or_point_elsewhere() {
    let frame = Placement {
        x: -780,
        y: 120,
        width: 1260,
        height: 840,
        scale: 1.5,
        generation: Some([9; 32]),
    };
    let target = Rect {
        x: -160,
        y: 300,
        width: 100,
        height: 68,
    };
    let bubble = Rect {
        x: -39,
        y: 220,
        width: 432,
        height: 228,
    };
    assert!(exact_cue(frame, target, bubble, "left", 334));
    assert!(exact_cue(
        frame,
        target,
        Rect { x: -620, ..bubble },
        "right",
        334
    ));
    assert!(!exact_cue(frame, target, bubble, "window", 334));
    assert!(!exact_cue(frame, target, bubble, "right", 334));
    assert!(!exact_cue(frame, target, bubble, "left", 368));
    assert!(!exact_cue(
        frame,
        target,
        Rect { x: -90, ..bubble },
        "left",
        334
    ));
    assert!(!exact_cue(
        frame,
        target,
        Rect { x: 170, ..bubble },
        "left",
        334
    ));
}

#[test]
fn automatic_prompt_cancel_is_never_a_proceed_command() {
    UI.with(|s| {
        let mut v = s.borrow_mut();
        let page = v.page.clone();
        let target = super::native_surface::NativeTarget::fixture();
        for pending in [
            Page::auto_binding(&target, super::StartAt::Workspace),
            Page::auto_binding(&target, super::StartAt::Bot),
            Page::step(1, Mode::Navigating),
        ] {
            v.page = pending;
            assert!(!v.page.primary.is_empty());
            assert!(hit(&v, (125 << 16) | 200) == Some(Control::Exit));
            assert!(hit(&v, (18 << 16) | 265) == Some(Control::Exit));
        }
        v.page = page;
    });
}

#[test]
fn deliberate_suppression_never_times_out_or_reappears_between_callbacks() {
    use super::native_surface::automatic::Cue;
    let wait = Duration::from_millis(1600);
    for cue in [Cue::Clear, Cue::Withdraw(11), Cue::CloseOffer(12)] {
        let state = Watch::after_request(&cue);
        assert_eq!(state, Watch::Concealed);
        assert!(!state.timed_out(wait));
    }
    let rect = Rect {
        x: 50,
        y: 20,
        width: 140,
        height: 45,
    };
    for cue in [Cue::Point(rect), Cue::Offer(rect, Instant::now() + wait)] {
        let visible = Watch::after_request(&cue);
        assert!(!visible.timed_out(Duration::from_millis(900)));
        assert!(visible.timed_out(Duration::from_millis(901)));
    }
}
