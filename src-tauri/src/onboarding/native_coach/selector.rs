//! An opt-in, non-activating selection surface. It only draws its own tinted
//! UI. No screen DC, image buffer, clipboard, keyboard or global hook is used.
use super::{
    language::tr,
    native_surface::{
        region::{Limit, Selection},
        Placement, Rect,
    },
    paint::{px, Canvas, ACTION, INK, INSET, PANEL, TEXT},
};
use std::{
    cell::RefCell,
    ptr::{null, null_mut},
    time::Instant,
};
use tokio::sync::oneshot;
use windows_sys::Win32::{
    Foundation::*,
    Graphics::Gdi::*,
    System::LibraryLoader::GetModuleHandleW,
    UI::{
        Input::KeyboardAndMouse::{GetCapture, ReleaseCapture, SetCapture},
        WindowsAndMessaging::*,
    },
};
const CLASS: *const u16 = windows_sys::core::w!("DccBuddyAreaSelector");

pub(super) struct Prompt {
    pub frame: Placement,
    pub limit: Limit,
    pub owner: u64,
    pub reply: oneshot::Sender<Selection>,
}

#[derive(Clone, Copy, PartialEq)]
enum Hit {
    Confirm,
    Cancel,
    Drag,
}

struct Draft {
    limit: Limit,
    from: Option<(i32, i32)>,
    rect: Option<Rect>,
    pressed: Option<Hit>,
    done: Option<Selection>,
}
impl Draft {
    fn new(limit: Limit) -> Self {
        Self {
            limit,
            from: None,
            rect: None,
            pressed: None,
            done: None,
        }
    }
    fn remaining(&self) -> u64 {
        (self
            .limit
            .deadline
            .saturating_duration_since(Instant::now())
            .as_millis() as u64)
            .div_ceil(1000)
    }
    fn hit(&self, x: i32, y: i32, scale: f64) -> Hit {
        let right = self.limit.bounds.width;
        if (px(6, scale)..px(42, scale)).contains(&y) {
            if x >= right - px(78, scale) {
                return Hit::Cancel;
            }
            if x >= right - px(180, scale) {
                return Hit::Confirm;
            }
        }
        Hit::Drag
    }
    fn press(&mut self, x: i32, y: i32, scale: f64) -> bool {
        if self.done.is_some() || self.remaining() == 0 {
            return false;
        }
        let hit = self.hit(x, y, scale);
        self.pressed = Some(hit);
        if hit == Hit::Drag {
            self.from = Some((x, y));
            self.rect = None;
            return true;
        }
        false
    }
    fn drag(&mut self, x: i32, y: i32) {
        let Some((left, top)) = self.from else { return };
        let b = self.limit.bounds;
        let selection = Rect {
            x: b.x.saturating_add(left.min(x)),
            y: b.y.saturating_add(top.min(y)),
            width: x.abs_diff(left) as i32,
            height: y.abs_diff(top) as i32,
        };
        self.rect = self.limit.accepts(selection).then_some(selection);
    }
    fn release(&mut self, x: i32, y: i32, scale: f64) {
        if self.done.is_some() {
            return;
        }
        if self.remaining() == 0 {
            self.done = Some(Selection::Expired);
            return;
        }
        let hit = self.hit(x, y, scale);
        match self.pressed.take() {
            Some(Hit::Drag) => {
                self.drag(x, y);
                self.from = None;
            }
            Some(Hit::Cancel) if hit == Hit::Cancel => self.done = Some(Selection::Cancelled),
            Some(Hit::Confirm) if hit == Hit::Confirm => {
                if let Some(rect) = self.rect.filter(|r| self.limit.accepts(*r)) {
                    self.done = Some(Selection::Confirmed(rect))
                }
            }
            _ => {}
        }
    }
}

struct State {
    draft: Draft,
    scale: f64,
    seconds: u64,
    reply: oneshot::Sender<Selection>,
}
thread_local! {static CURRENT:RefCell<Option<State>>=const{RefCell::new(None)};}
fn update(f: impl FnOnce(&mut State)) {
    CURRENT.with(|s| {
        if let Some(state) = s.borrow_mut().as_mut() {
            f(state)
        }
    })
}

unsafe fn paint(dc: HDC, s: &State) {
    let c = Canvas { dc, scale: s.scale };
    let b = s.draft.limit.bounds;
    let w = (b.width as f64 / s.scale) as i32;
    let h = (b.height as f64 / s.scale) as i32;
    c.block([0, 0, w + 1, h + 1], PANEL, 0);
    if let Some(r) = s.draft.rect {
        let x = ((r.x - b.x) as f64 / s.scale) as i32;
        let y = ((r.y - b.y) as f64 / s.scale) as i32;
        let width = (r.width as f64 / s.scale) as i32;
        let height = (r.height as f64 / s.scale) as i32;
        c.block([x, y, x + width, y + height], ACTION, 0);
        // Keep the whole overlay hit-testable, including inside the outline.
        c.block([x + 2, y + 2, x + width - 2, y + height - 2], INSET, 0);
    }
    c.block([0, 0, w, 48], INSET, 0);
    let countdown = format!("{}s", s.draft.remaining());
    c.label([8, 0, 57, 48], &countdown, 14, 700, ACTION, true);
    c.label(
        [60, 0, w - 183, 48],
        tr(
            "只框机器人图标和文字，不含聊天、扫码或凭据",
            "Bot icon and label only. No chats or secrets.",
            "ボットと文字のみ。会話や認証情報を含めないでください。",
        ),
        13,
        600,
        TEXT,
        false,
    );
    let ready = s.draft.rect.is_some() && s.draft.from.is_none();
    c.block(
        [w - 180, 6, w - 82, 42],
        if ready { ACTION } else { PANEL },
        7,
    );
    c.label(
        [w - 180, 6, w - 82, 42],
        tr("确认识别", "Confirm", "確定"),
        13,
        600,
        if ready { INK } else { TEXT },
        true,
    );
    c.block([w - 78, 6, w - 6, 42], PANEL, 7);
    c.label(
        [w - 78, 6, w - 6, 42],
        tr("取消", "Cancel", "取消"),
        13,
        600,
        TEXT,
        true,
    );
}

// Only messages received by this specific application-owned overlay reach Draft.
unsafe extern "system" fn proc(hwnd: HWND, msg: u32, _w: WPARAM, l: LPARAM) -> LRESULT {
    let x = l as i16 as i32;
    let y = (l >> 16) as i16 as i32;
    match msg {
        WM_MOUSEACTIVATE => return MA_NOACTIVATE as isize,
        WM_ERASEBKGND => return 1,
        WM_PAINT => {
            let mut ps = PAINTSTRUCT::default();
            let dc = BeginPaint(hwnd, &mut ps);
            if !dc.is_null() {
                update(|s| paint(dc, s));
            }
            EndPaint(hwnd, &ps);
            return 0;
        }
        WM_LBUTTONDOWN => {
            let mut drag = false;
            update(|s| drag = s.draft.press(x, y, s.scale));
            if drag {
                SetCapture(hwnd);
                if GetCapture() != hwnd {
                    update(|s| s.draft.done = Some(Selection::Cancelled));
                }
            }
        }
        WM_MOUSEMOVE if GetCapture() == hwnd => update(|s| s.draft.drag(x, y)),
        WM_LBUTTONUP => {
            update(|s| s.draft.release(x, y, s.scale));
            if GetCapture() == hwnd {
                ReleaseCapture();
            }
        }
        WM_CAPTURECHANGED => update(|s| {
            if s.draft.from.is_some() {
                s.draft.done = Some(Selection::Cancelled)
            }
        }),
        WM_RBUTTONUP | WM_CANCELMODE | WM_CLOSE | WM_DPICHANGED => {
            update(|s| s.draft.done = Some(Selection::Cancelled))
        }
        _ => return DefWindowProcW(hwnd, msg, _w, l),
    }
    InvalidateRect(hwnd, null(), 0);
    0
}

pub(super) struct Overlay {
    hwnd: HWND,
}
impl Overlay {
    pub fn show(prompt: Prompt) -> Result<Self, ()> {
        let b = prompt.limit.bounds;
        let scale = prompt.frame.scale;
        if prompt.owner == 0
            || b.width < px(330, scale)
            || b.height < px(100, scale)
            || prompt.limit.deadline <= Instant::now()
        {
            let _ = prompt.reply.send(Selection::Cancelled);
            return Err(());
        }
        // SAFETY: own registered class with fixed procedure and exact native
        // owner. No external window properties or graphics contexts are read.
        unsafe {
            let h = GetModuleHandleW(null());
            let class = WNDCLASSW {
                hInstance: h,
                lpfnWndProc: Some(proc),
                lpszClassName: CLASS,
                hCursor: LoadCursorW(null_mut(), IDC_CROSS),
                ..Default::default()
            };
            if RegisterClassW(&class) == 0 && GetLastError() != ERROR_CLASS_ALREADY_EXISTS {
                return Err(());
            }
            let hwnd = CreateWindowExW(
                WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_LAYERED,
                CLASS,
                windows_sys::core::w!("DCC Buddy · 选择应用区"),
                WS_POPUP,
                b.x,
                b.y,
                b.width,
                b.height,
                prompt.owner as usize as HWND,
                null_mut(),
                h,
                null(),
            );
            if hwnd.is_null() {
                return Err(());
            }
            if SetLayeredWindowAttributes(hwnd, 0, 125, LWA_ALPHA) == 0 {
                DestroyWindow(hwnd);
                return Err(());
            }
            CURRENT.with(|s| {
                *s.borrow_mut() = Some(State {
                    draft: Draft::new(prompt.limit),
                    scale,
                    seconds: 0,
                    reply: prompt.reply,
                })
            });
            ShowWindow(hwnd, SW_SHOWNOACTIVATE);
            UpdateWindow(hwnd);
            Ok(Self { hwnd })
        }
    }
    pub fn tick(&mut self) -> bool {
        let mut redraw = false;
        let mut finished = false;
        update(|s| {
            let seconds = s.draft.remaining();
            if seconds == 0 {
                s.draft.done = Some(Selection::Expired)
            }
            if s.reply.is_closed() {
                s.draft.done = Some(Selection::Cancelled)
            }
            if s.seconds != seconds {
                redraw = true;
                s.seconds = seconds;
            }
            finished = s.draft.done.is_some();
        });
        if redraw {
            unsafe {
                InvalidateRect(self.hwnd, null(), 0);
            }
        }
        finished
    }
    pub fn abort(&mut self) {
        update(|s| s.draft.done = Some(Selection::Cancelled))
    }
}
impl Drop for Overlay {
    fn drop(&mut self) {
        let state = CURRENT.with(|s| s.borrow_mut().take());
        unsafe {
            if GetCapture() == self.hwnd {
                ReleaseCapture();
            }
            ShowWindow(self.hwnd, SW_HIDE);
            DestroyWindow(self.hwnd);
        }
        // No confirmation can reach the provider until our overlay has gone.
        if let Some(s) = state {
            let _ = s.reply.send(s.draft.done.unwrap_or(Selection::Cancelled));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn draft() -> Draft {
        Draft::new(Limit {
            bounds: Rect {
                x: -2150,
                y: -400,
                width: 1300,
                height: 780,
            },
            deadline: Instant::now() + std::time::Duration::from_secs(60),
        })
    }
    #[test]
    fn reverse_drag_at_negative_origin_requires_a_separate_confirmation() {
        let mut d = draft();
        d.press(400, 350, 1.5);
        d.release(150, 150, 1.5);
        assert!(d.done.is_none());
        let expected = Rect {
            x: -2000,
            y: -250,
            width: 250,
            height: 200,
        };
        assert_eq!(d.rect, Some(expected));
        d.release(1120, 25, 1.5);
        assert!(d.done.is_none());
        d.press(1120, 25, 1.5);
        d.release(1120, 25, 1.5);
        assert!(matches!(d.done,Some(Selection::Confirmed(r)) if r==expected))
    }
    #[test]
    fn empty_oversized_or_invalid_drags_never_submit() {
        for end in [(1, 1), (1300, 780), (1301, 700), (-20, 400)] {
            let mut d = draft();
            d.press(0, 0, 1.);
            d.release(end.0, end.1, 1.);
            d.press(1160, 22, 1.);
            d.release(1160, 22, 1.);
            assert!(d.done.is_none())
        }
    }
    #[test]
    fn expiration_or_cancel_discards_pending_work() {
        let mut d = draft();
        d.press(120, 130, 1.);
        d.release(320, 310, 1.);
        d.press(1280, 20, 1.);
        d.release(1280, 20, 1.);
        assert!(matches!(d.done, Some(Selection::Cancelled)));
        let mut d = draft();
        d.press(200, 200, 1.);
        d.limit.deadline = Instant::now();
        d.release(300, 300, 1.);
        assert!(matches!(d.done, Some(Selection::Expired)))
    }
}
