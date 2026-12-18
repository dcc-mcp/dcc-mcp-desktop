//! Render a provider-owned proposal without inspecting the host. The only
//! actionable HWND is the button. No input message can approve the proposal.
use super::{
    language::tr,
    native_surface::{Placement, Rect},
    paint::{px, ACTION, INK},
};
use std::{
    cell::{Cell, RefCell},
    collections::HashMap,
    mem::size_of,
    ptr::{null, null_mut},
    rc::Rc,
    sync::OnceLock,
    time::Instant,
};
use windows_sys::Win32::{
    Foundation::*, Graphics::Gdi::*, System::LibraryLoader::GetModuleHandleW,
    UI::WindowsAndMessaging::*,
};

const CLASS: *const u16 = windows_sys::core::w!("DccBuddyWorkbenchConsent");
const EDGE: i32 = 2; // Physical pixels, including at fractional DPI.
const UNAVAILABLE: &str = "cueUnavailable";
type Result<T> = std::result::Result<T, &'static str>;

#[derive(Debug)]
struct Layout {
    button: Rect,
    outline: [Rect; 4],
}

// Never use a full-sized transparent surface: its bounding box alone could
// invalidate the provider's independent visibility check over the app tiles.
fn layout(frame: Placement, area: Rect) -> Option<Layout> {
    let scale = frame.scale;
    if !(1.0..=4.0).contains(&scale) || area.width <= 0 || area.height <= 0 {
        return None;
    }
    let right = frame.x.checked_add(frame.width)?;
    let bottom = frame.y.checked_add(frame.height)?;
    let x0 = area.x.checked_sub(EDGE)?;
    let y0 = area.y.checked_sub(EDGE)?;
    let x1 = area.x.checked_add(area.width)?.checked_add(EDGE)?;
    let y1 = area.y.checked_add(area.height)?.checked_add(EDGE)?;
    if x0 < frame.x || y0 < frame.y || x1 > right || y1 > bottom {
        return None;
    }
    let span = x1.checked_sub(x0)?;
    let outline = [
        Rect {
            x: x0,
            y: y0,
            width: span,
            height: EDGE,
        },
        Rect {
            x: x0,
            y: y1 - EDGE,
            width: span,
            height: EDGE,
        },
        Rect {
            x: x0,
            y: area.y,
            width: EDGE,
            height: area.height,
        },
        Rect {
            x: x1 - EDGE,
            y: area.y,
            width: EDGE,
            height: area.height,
        },
    ];
    let min_w = (156. * scale).ceil() as i32;
    let min_h = (44. * scale).ceil() as i32;
    let width = frame.width.min(px(420, scale));
    let height = frame.height.min(px(56, scale));
    if width < min_w || height < min_h {
        return None;
    }
    let gap = px(6, scale);
    // Prefer a wide label above or below, then use a compact side button.
    let cx = area.x + area.width / 2;
    let cy = area.y + area.height / 2;
    let vertical = [(y0 - frame.y, true), (bottom - y1, false)];
    let horizontal = [(x0 - frame.x, true), (right - x1, false)];
    let button = if let Some((room, above)) = vertical
        .into_iter()
        .filter(|(room, _)| *room >= min_h)
        .max_by_key(|&(room, above)| (room.min(height + gap), above))
    {
        let h = room.min(height);
        let dy = (room - h).min(gap);
        Rect {
            x: cx.saturating_sub(width / 2).clamp(frame.x, right - width),
            y: if above { y0 - dy - h } else { y1 + dy },
            width,
            height: h,
        }
    } else {
        let (room, left) = horizontal
            .into_iter()
            .filter(|(room, _)| *room >= min_w)
            .max_by_key(|&(room, _)| room)?;
        let w = room.min(width);
        let dx = (room - w).min(gap);
        Rect {
            x: if left { x0 - dx - w } else { x1 + dx },
            y: cy
                .saturating_sub(height / 2)
                .clamp(frame.y, bottom - height),
            width: w,
            height,
        }
    };
    Some(Layout { button, outline })
}

fn caption(full: bool) -> &'static str {
    if full {
        tr(
            "我确认高亮区仅为工作台应用列表，识别并打开",
            "I confirm only Workbench apps are outlined. Scan and open",
            "枠内はアプリ一覧のみと確認して、認識して開く",
        )
    } else {
        tr("识别并打开", "Scan and open", "認識して開く")
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Status {
    Pending,
    Painted,
    Cancelled,
    Failed,
}
impl Status {
    fn check(self, now: Instant, deadline: Instant) -> Result<()> {
        if now >= deadline {
            return Err("autoExpired");
        }
        match self {
            Self::Painted => Ok(()),
            Self::Cancelled => Err("interrupted"),
            Self::Pending | Self::Failed => Err(UNAVAILABLE),
        }
    }
    fn after_paint(self, succeeded: bool) -> Self {
        match self {
            Self::Failed | Self::Cancelled => self,
            _ if succeeded => Self::Painted,
            _ => Self::Failed,
        }
    }
}

struct Pane {
    rect: Rect,
    button_scale: Option<f64>,
    status: Cell<Status>,
}

// Handles are reusable. Only the matching thread-local registration may be
// painted, inspected or destroyed. No callback borrows the map across Win32.
thread_local! {
    static PANES: RefCell<HashMap<HWND, Rc<Pane>>> = RefCell::new(HashMap::new());
}

fn registered(hwnd: HWND) -> Option<Rc<Pane>> {
    PANES.with(|all| all.borrow().get(&hwnd).cloned())
}

struct Surface {
    hwnd: HWND,
    pane: Rc<Pane>,
}

impl Surface {
    fn create(owner: HWND, rect: Rect, button_scale: Option<f64>) -> Result<Self> {
        let mut ex = WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE;
        if button_scale.is_none() {
            ex |= WS_EX_TRANSPARENT;
        }
        let title: Vec<u16> = if button_scale.is_some() {
            caption(true)
        } else {
            ""
        }
        .encode_utf16()
        .chain(Some(0))
        .collect();
        // SAFETY: all surfaces are created and destroyed on the coach's
        // per-monitor-DPI thread. The owner handle came from the scoped lease.
        let hwnd = unsafe {
            CreateWindowExW(
                ex,
                CLASS,
                title.as_ptr(),
                WS_POPUP,
                rect.x,
                rect.y,
                rect.width,
                rect.height,
                owner,
                null_mut(),
                GetModuleHandleW(null()),
                null(),
            )
        };
        if hwnd.is_null() {
            return Err(UNAVAILABLE);
        }
        let pane = Rc::new(Pane {
            rect,
            button_scale,
            status: Cell::new(Status::Pending),
        });
        PANES.with(|all| all.borrow_mut().insert(hwnd, pane.clone()));
        let surface = Self { hwnd, pane };
        // SAFETY: the handle is ours. Force a full paint on this thread before
        // the caller can disclose the button HWND to the provider.
        unsafe {
            if SetWindowPos(
                hwnd,
                HWND_TOP,
                rect.x,
                rect.y,
                rect.width,
                rect.height,
                SWP_NOACTIVATE | SWP_NOOWNERZORDER | SWP_SHOWWINDOW,
            ) == 0
                || RedrawWindow(hwnd, null(), null_mut(), RDW_INVALIDATE | RDW_UPDATENOW) == 0
            {
                return Err(UNAVAILABLE);
            }
        }
        Ok(surface)
    }

    fn owned(&self) -> bool {
        registered(self.hwnd).is_some_and(|state| Rc::ptr_eq(&state, &self.pane))
    }

    fn check(&self, owner: HWND, deadline: Instant) -> Result<()> {
        self.pane.status.get().check(Instant::now(), deadline)?;
        let r = self.pane.rect;
        let mut actual = RECT::default();
        // SAFETY: validate only our own popup, never query the owner's contents.
        let valid = self.owned()
            && unsafe {
                IsWindowVisible(self.hwnd) != 0
                    && IsIconic(self.hwnd) == 0
                    && GetWindow(self.hwnd, GW_OWNER) == owner
                    && GetWindowRect(self.hwnd, &mut actual) != 0
            };
        if !valid
            || (actual.left, actual.top, actual.right, actual.bottom)
                != (r.x, r.y, r.x + r.width, r.y + r.height)
        {
            return Err("changed");
        }
        Ok(())
    }
}

impl Drop for Surface {
    fn drop(&mut self) {
        if self.owned() {
            // SAFETY: same thread, same instance. Withdraw the button first.
            unsafe {
                ShowWindow(self.hwnd, SW_HIDE);
                if self.owned() {
                    DestroyWindow(self.hwnd);
                }
            }
        }
    }
}

pub(super) struct Overlay {
    button: Surface,
    outline: Vec<Surface>,
    owner: HWND,
    deadline: Instant,
}

impl Drop for Overlay {
    fn drop(&mut self) {
        // Invalidate the entire proposal before any reentrant destruction
        // messages. Surface guards release the button, then all four strips.
        self.button.pane.status.set(Status::Cancelled);
        for edge in &self.outline {
            edge.pane.status.set(Status::Cancelled);
        }
    }
}

impl Overlay {
    pub(super) fn show(
        owner: u64,
        frame: Placement,
        bounds: Rect,
        deadline: Instant,
    ) -> Result<Self> {
        if Instant::now() >= deadline {
            return Err("autoExpired");
        }
        let owner = usize::try_from(owner).map_err(|_| "changed")? as HWND;
        if owner.is_null() {
            return Err("changed");
        }
        let layout = layout(frame, bounds).ok_or("autoArea")?;
        // SAFETY: the class name has static storage and proc lives in our module.
        unsafe {
            let class = WNDCLASSW {
                hInstance: GetModuleHandleW(null()),
                lpszClassName: CLASS,
                lpfnWndProc: Some(proc),
                hCursor: LoadCursorW(null_mut(), IDC_HAND),
                ..Default::default()
            };
            if RegisterClassW(&class) == 0 && GetLastError() != ERROR_CLASS_ALREADY_EXISTS {
                return Err(UNAVAILABLE);
            }
        }
        let outline = layout
            .outline
            .into_iter()
            .map(|r| Surface::create(owner, r, None))
            .collect::<Result<Vec<_>>>()?;
        let button = Surface::create(owner, layout.button, Some(frame.scale))?;
        let mut overlay = Self {
            button,
            outline,
            owner,
            deadline,
        };
        overlay.tick()?;
        Ok(overlay)
    }

    pub(super) fn hwnd(&self) -> u64 {
        self.button.hwnd as usize as u64
    }

    pub(super) fn tick(&mut self) -> Result<()> {
        self.button.check(self.owner, self.deadline)?;
        for edge in &self.outline {
            edge.check(self.owner, self.deadline)?;
        }
        Ok(())
    }
}

// Decode only the pinned local portrait, never any desktop pixels. The shared
// bubble canvas is best-effort, whereas this cue must verify every draw.
fn portrait() -> Option<&'static [u8]> {
    static DATA: OnceLock<Option<Vec<u8>>> = OnceLock::new();
    DATA.get_or_init(|| {
        let image = image::load_from_memory(include_bytes!(
            "../../../../public/branding/portraits/chick.webp"
        ))
        .ok()?;
        let mut bgra = image.thumbnail_exact(64, 64).to_rgba8().into_raw();
        let background = ACTION.to_le_bytes();
        for pixel in bgra.chunks_exact_mut(4) {
            let alpha = u32::from(pixel[3]);
            for i in 0..3 {
                pixel[i] =
                    ((u32::from(pixel[i]) * alpha + u32::from(background[i]) * (255 - alpha) + 127)
                        / 255) as u8;
            }
            pixel.swap(0, 2);
        }
        Some(bgra)
    })
    .as_deref()
}

unsafe fn button(dc: HDC, r: RECT, scale: f64) -> bool {
    let Some(data) = portrait() else { return false };
    let size = px(32, scale);
    let inset = px(8, scale);
    let bitmap = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: 64,
            biHeight: -64,
            biPlanes: 1,
            biBitCount: 32,
            ..Default::default()
        },
        ..Default::default()
    };
    // SAFETY: dc belongs to this WM_PAINT, BGRA is an immutable 64x64 local asset.
    unsafe {
        if StretchDIBits(
            dc,
            inset,
            (r.bottom - size) / 2,
            size,
            size,
            0,
            0,
            64,
            64,
            data.as_ptr().cast(),
            &bitmap,
            DIB_RGB_COLORS,
            SRCCOPY,
        ) <= 0
        {
            return false;
        }
        let font = CreateFontW(
            -px(13, scale),
            0,
            0,
            0,
            600,
            0,
            0,
            0,
            DEFAULT_CHARSET.into(),
            0,
            0,
            CLEARTYPE_QUALITY.into(),
            0,
            windows_sys::core::w!("Microsoft YaHei UI"),
        );
        if font.is_null() {
            return false;
        }
        let old = SelectObject(dc, font);
        // Keep the physical confirmation button stationary. Both lines
        // are drawn into the same HWND, including at fractional DPI.
        let draw_line = |top: i32, bottom: i32, options: [&str; 2]| {
            let mut text_box = RECT {
                left: size + 2 * inset,
                top,
                right: r.right - inset,
                bottom,
            };
            options.into_iter().any(|caption| {
                let label: Vec<u16> = caption.encode_utf16().collect();
                let count = label.len() as i32;
                let mut extent = SIZE::default();
                GetTextExtentPoint32W(dc, label.as_ptr(), count, &mut extent) != 0
                    && extent.cx <= text_box.right - text_box.left
                    && extent.cy <= bottom - top
                    && DrawTextW(
                        dc,
                        label.as_ptr(),
                        count,
                        &mut text_box,
                        DT_SINGLELINE | DT_CENTER | DT_VCENTER | DT_NOPREFIX,
                    ) > 0
            })
        };
        let middle = r.bottom / 2;
        let painted = !old.is_null()
            && SetTextColor(dc, INK) != CLR_INVALID
            && SetBkMode(dc, TRANSPARENT as i32) != 0
            && draw_line(0, middle, [caption(true), caption(false)])
            && draw_line(
                middle,
                r.bottom,
                [
                    tr(
                        "请稍候再点，点后保持鼠标静止",
                        "Pause briefly. Keep the pointer still after clicking.",
                        "少し待って押し、その後はマウスを動かさないでください。",
                    ),
                    tr("点后请勿移动", "Keep still", "押した後は静止"),
                ],
            );
        if !old.is_null() {
            SelectObject(dc, old);
        }
        DeleteObject(font);
        painted
    }
}

unsafe fn draw(hwnd: HWND, pane: &Pane) -> bool {
    let mut ps = PAINTSTRUCT::default();
    let r = RECT {
        left: 0,
        top: 0,
        right: pane.rect.width,
        bottom: pane.rect.height,
    };
    // SAFETY: only paint this popup's client rectangle. No screen DC is acquired.
    unsafe {
        let dc = BeginPaint(hwnd, &mut ps);
        if dc.is_null() {
            return false;
        }
        let brush = CreateSolidBrush(ACTION);
        let full = ps.rcPaint.left == 0
            && ps.rcPaint.top == 0
            && ps.rcPaint.right == r.right
            && ps.rcPaint.bottom == r.bottom;
        let ok = (full || pane.status.get() == Status::Painted)
            && !brush.is_null()
            && FillRect(dc, &r, brush) != 0
            && pane.button_scale.is_none_or(|scale| button(dc, r, scale))
            && GdiFlush() != 0;
        if !brush.is_null() {
            DeleteObject(brush);
        }
        EndPaint(hwnd, &ps) != 0 && ok
    }
}

fn invalidates(msg: u32, w: WPARAM) -> bool {
    matches!(
        msg,
        WM_CLOSE | WM_CANCELMODE | WM_DPICHANGED | WM_DESTROY | WM_NCDESTROY
    ) || (msg == WM_SHOWWINDOW && w == 0)
}

unsafe extern "system" fn proc(hwnd: HWND, msg: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    if let Some(pane) = registered(hwnd) {
        if invalidates(msg, w) {
            pane.status.set(Status::Cancelled);
        }
        match msg {
            WM_MOUSEACTIVATE => return MA_NOACTIVATE as isize,
            WM_NCHITTEST if pane.button_scale.is_none() => return HTTRANSPARENT as isize,
            WM_ERASEBKGND => return 1,
            WM_PAINT => {
                // SAFETY: invoked only for this window class on its owning thread.
                let ok = unsafe { draw(hwnd, &pane) };
                pane.status.set(pane.status.get().after_paint(ok));
                return 0;
            }
            WM_CLOSE | WM_CANCELMODE | WM_DPICHANGED => return 0,
            WM_NCDESTROY => {
                PANES.with(|all| all.borrow_mut().remove(&hwnd));
            }
            _ => {}
        }
    }
    // SAFETY: pass unhandled messages to the class default. In particular,
    // button presses never change our lifetime or grant recognition.
    unsafe { DefWindowProcW(hwnd, msg, w, l) }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    fn frame(scale: f64) -> Placement {
        Placement {
            x: -2150,
            y: -450,
            width: px(1024, scale),
            height: px(680, scale),
            generation: Some([1; 32]),
            scale,
        }
    }

    fn rect(x: i32, y: i32, width: i32, height: i32) -> Rect {
        Rect {
            x,
            y,
            width,
            height,
        }
    }

    fn overlap(a: Rect, b: Rect) -> bool {
        a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
    }

    #[test]
    fn scaled_negative_origins_keep_four_exact_physical_strips_outside_the_proposal() {
        for scale in [1., 1.25, 1.5, 1.75, 2., 2.5, 3., 4.] {
            let p = frame(scale);
            for top in [2, px(102, scale), p.height - px(315, scale) - 2] {
                let a = rect(p.x + 2, p.y + top, px(600, scale), px(315, scale));
                let Layout { button, outline } = layout(p, a).unwrap();
                let Rect {
                    x,
                    y,
                    width: w,
                    height: h,
                } = a;
                assert_eq!(
                    outline,
                    [
                        rect(x - 2, y - 2, w + 4, 2),
                        rect(x - 2, y + h, w + 4, 2),
                        rect(x - 2, y, 2, h),
                        rect(x + w, y, 2, h),
                    ]
                );
                assert_eq!(
                    (button.width, button.height),
                    (px(420, scale), px(56, scale))
                );
                for edge in outline {
                    assert!(!overlap(edge, a) && !overlap(edge, button));
                }
                for r in outline.into_iter().chain([button]) {
                    assert!(r.x >= p.x && r.y >= p.y);
                    assert!(r.x + r.width <= p.x + p.width && r.y + r.height <= p.y + p.height);
                }
                assert!(!overlap(a, button));
                assert!((button.y - y - h).max(y - button.y - button.height) <= px(96, scale));
            }
        }
    }

    #[test]
    fn uses_a_narrow_gap_or_the_free_side_without_covering_the_app() {
        let p = Placement {
            width: 156,
            height: 180,
            ..frame(1.)
        };
        let a = rect(p.x + 2, p.y + 46, 152, 132);
        let button = layout(p, a).unwrap().button;
        assert_eq!(button, rect(p.x, p.y, 156, 44));
        assert!(layout(Placement { width: 155, ..p }, a).is_none());
        let p = frame(1.5);
        for left in [2, p.width - 602] {
            let a = rect(p.x + left, p.y + 2, 600, p.height - 4);
            let button = layout(p, a).unwrap().button;
            assert!(!overlap(a, button));
            assert!(button.width >= px(156, p.scale));
            assert!(
                (button.x - a.x - a.width).max(a.x - button.x - button.width) <= px(96, p.scale)
            );
        }
    }

    #[test]
    fn never_shifts_the_authorized_area_to_make_a_proposal_fit() {
        let p = frame(1.);
        for a in [
            rect(p.x - 1, p.y + 90, 100, 80),
            rect(p.x + 1, p.y + 90, 100, 80),
            rect(p.x + 90, p.y + 1, 100, 80),
            rect(p.x + 2, p.y + 2, p.width - 4, p.height - 4),
            rect(i32::MIN, 0, 20, 40),
            rect(i32::MAX - 16, 0, 20, 40),
            rect(p.x + 10, p.y + 10, -1, 80),
        ] {
            assert!(layout(p, a).is_none());
        }
        let a = rect(p.x + 20, p.y + 100, 100, 100);
        assert!(layout(
            Placement {
                scale: f64::NAN,
                ..p
            },
            a
        )
        .is_none());
        assert!(layout(Placement { x: i32::MAX, ..p }, a).is_none());
    }

    #[test]
    fn closing_or_hiding_invalidates_but_a_click_never_dismisses_the_offer() {
        for msg in [
            WM_CLOSE,
            WM_CANCELMODE,
            WM_DPICHANGED,
            WM_DESTROY,
            WM_NCDESTROY,
            WM_SHOWWINDOW,
        ] {
            assert!(invalidates(msg, 0));
        }
        assert!(!invalidates(WM_SHOWWINDOW, 1));
        for msg in [WM_LBUTTONDOWN, WM_LBUTTONUP, WM_PAINT] {
            assert!(!invalidates(msg, 0));
        }
    }

    #[test]
    fn pending_expired_failed_or_closed_panes_never_issue_a_ready_receipt() {
        let now = Instant::now();
        let deadline = now + Duration::from_millis(400);
        assert_eq!(Status::Pending.check(now, deadline), Err(UNAVAILABLE));
        let painted = Status::Pending.after_paint(true);
        assert_eq!(painted.check(now, deadline), Ok(()));
        assert_eq!(painted.check(deadline, deadline), Err("autoExpired"));
        assert_eq!(
            painted
                .after_paint(false)
                .after_paint(true)
                .check(now, deadline),
            Err(UNAVAILABLE)
        );
        assert_eq!(
            Status::Cancelled.after_paint(true).check(now, deadline),
            Err("interrupted")
        );
    }
}
