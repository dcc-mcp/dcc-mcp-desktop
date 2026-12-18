//! GDI rendering for our two private window classes. No foreign HDC is accepted.
use super::{Mode, Page};
use std::{mem::size_of, sync::OnceLock};
use windows_sys::Win32::{
    Foundation::{COLORREF, POINT, RECT},
    Graphics::Gdi::*,
};

// DCC Studio dark tokens, pinned by artwork.lock.
const fn rgb(hex: u32) -> COLORREF {
    (hex & 0x00ff00) | (hex >> 16) | ((hex & 255) << 16)
}
pub(super) const CANVAS: u32 = rgb(0x0D1728);
pub(super) const PANEL: u32 = rgb(0x142338);
pub(super) const INSET: u32 = rgb(0x20344D);
pub(super) const TEXT: u32 = rgb(0xF1F7FC);
pub(super) const SECONDARY: u32 = rgb(0xB2C4D9);
pub(super) const ACTION: u32 = rgb(0x57D4F3);
pub(super) const INK: u32 = rgb(0x102544);
pub(super) const WARNING: u32 = rgb(0xFFC373);
const PORTRAIT: &[u8] = include_bytes!("../../../../public/branding/portraits/chick.webp");

fn pixels() -> &'static [u8] {
    static BGRA: OnceLock<Vec<u8>> = OnceLock::new();
    BGRA.get_or_init(|| {
        let Ok(image) = image::load_from_memory(PORTRAIT) else {
            return Vec::new();
        };
        let mut data = image.thumbnail_exact(96, 96).into_rgba8().into_raw();
        for p in data.chunks_exact_mut(4) {
            let a = p[3] as u32;
            for (src, bg) in p[..3].iter_mut().zip([0x14, 0x23, 0x38]) {
                *src = ((u32::from(*src) * a + bg * (255 - a) + 127) / 255) as u8;
            }
            p.swap(0, 2);
        }
        data
    })
}

pub(super) fn px(value: i32, scale: f64) -> i32 {
    (value as f64 * scale).round() as i32
}

pub(super) struct Canvas {
    pub dc: HDC,
    pub scale: f64,
}

impl Canvas {
    fn rect(&self, area: [i32; 4]) -> RECT {
        let [left, top, right, bottom] = area.map(|n| px(n, self.scale));
        RECT {
            left,
            top,
            right,
            bottom,
        }
    }
    pub(super) fn block(&self, area: [i32; 4], color: u32, radius: i32) {
        let r = self.rect(area);
        let d = px(radius * 2, self.scale);
        // SAFETY: self.dc belongs to the current paint message; neither object
        // is selected into a DC, and both are released here.
        unsafe {
            let brush = CreateSolidBrush(color);
            if radius == 0 {
                FillRect(self.dc, &r, brush);
            } else {
                let region = CreateRoundRectRgn(r.left, r.top, r.right + 1, r.bottom + 1, d, d);
                FillRgn(self.dc, region, brush);
                DeleteObject(region);
            }
            DeleteObject(brush);
        }
    }

    pub(super) fn label(
        &self,
        area: [i32; 4],
        label: &str,
        size: i32,
        weight: i32,
        color: u32,
        center: bool,
    ) {
        let mut r = self.rect(area);
        let text: Vec<_> = label.encode_utf16().collect();
        let align = if center { DT_CENTER } else { DT_LEFT };
        // SAFETY: DrawTextW uses the explicit length. The previous font is
        // restored before the transient GDI font is destroyed.
        unsafe {
            let font = CreateFontW(
                -px(size, self.scale),
                0,
                0,
                0,
                weight,
                0,
                0,
                0,
                DEFAULT_CHARSET as u32,
                0,
                0,
                CLEARTYPE_QUALITY as u32,
                0,
                windows_sys::core::w!("Microsoft YaHei UI"),
            );
            let prior = SelectObject(self.dc, font);
            SetTextColor(self.dc, color);
            SetBkMode(self.dc, TRANSPARENT as i32);
            DrawTextW(
                self.dc,
                text.as_ptr(),
                text.len() as i32,
                &mut r,
                align | DT_SINGLELINE | DT_VCENTER | DT_END_ELLIPSIS | DT_NOPREFIX,
            );
            SelectObject(self.dc, prior);
            DeleteObject(font);
        }
    }

    pub(super) fn bubble(&self, page: &Page, side: &str, _offset: i32, marked: bool) {
        self.block(
            [0, 0, 289, 153],
            if side == "window" { INSET } else { ACTION },
            0,
        );
        let l = if side == "left" { 11 } else { 0 };
        let r = if side == "right" { 277 } else { 288 };
        self.block([l + 1, 1, r - 1, 151], PANEL, 11);
        let bytes = pixels();
        if !bytes.is_empty() {
            let info = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: 96,
                    biHeight: -96,
                    biPlanes: 1,
                    biBitCount: 32,
                    biCompression: BI_RGB,
                    ..Default::default()
                },
                ..Default::default()
            };
            // SAFETY: pixels() supplies a fixed 96 x 96 top-down BGRA image.
            unsafe {
                StretchDIBits(
                    self.dc,
                    px(l + 10, self.scale),
                    px(9, self.scale),
                    px(48, self.scale),
                    px(48, self.scale),
                    0,
                    0,
                    96,
                    96,
                    bytes.as_ptr().cast(),
                    &info,
                    DIB_RGB_COLORS,
                    SRCCOPY,
                );
            }
        }
        let accent = if page.mode == Mode::Stopped {
            WARNING
        } else {
            ACTION
        };
        let marking = super::marker::Marker::available(page);
        let resume = page.mode == Mode::CanResume;
        if resume {
            self.block([143, 5, 236, 30], INSET, 6);
            self.label(
                [143, 5, 236, 30],
                super::language::tr("已在工作台", "In Workbench", "移動済み"),
                12,
                600,
                ACTION,
                true,
            );
        }
        if marking {
            use super::language::tr;
            let handle = super::marker::HANDLE;
            self.block(handle, INSET, 6);
            self.label(
                handle,
                if marked {
                    tr("⊕ 重新标记", "⊕ Re-mark", "⊕ 再指定")
                } else {
                    tr("⊕ 标记位置", "⊕ Drag mark", "⊕ 位置指定")
                },
                12,
                600,
                ACTION,
                true,
            );
        }
        self.label(
            [l + 66, 8, r - 36, 28],
            if marking || resume {
                "小 C"
            } else {
                "DCC Buddy  ·  小 C"
            },
            12,
            600,
            accent,
            false,
        );
        self.label([l + 66, 28, r - 32, 59], &page.title, 17, 600, TEXT, false);
        self.label([r - 36, 6, r - 4, 38], "×", 20, 500, SECONDARY, true);
        let description = if marked && marking {
            super::language::tr(
                "这是你的标记，仅供指引。\n请自行打开后再确认。",
                "Your mark is a visual hint only.\nOpen the entry before confirming.",
                "手動の目印です。対象を開いてから\n確認してください。",
            )
        } else {
            &page.body
        };
        for (i, line) in description.lines().take(2).enumerate() {
            let top = 62 + i as i32 * 20;
            self.label(
                [l + 14, top, r - 10, top + 20],
                line,
                13,
                400,
                SECONDARY,
                false,
            );
        }
        if !page.secondary.is_empty() {
            self.block([l + 14, 110, 133, 141], INSET, 7);
            self.label([l + 14, 110, 133, 141], page.secondary, 13, 500, TEXT, true);
        }
        if !page.primary.is_empty() {
            self.block([141, 110, r - 14, 141], ACTION, 7);
            self.label([141, 110, r - 14, 141], page.primary, 13, 600, INK, true);
        } else if page.secondary.is_empty() {
            self.block([l + 14, 124, r - 14, 127], INSET, 0);
            self.block([l + 14, 124, l + 92, 127], ACTION, 0);
        }
    }

    pub(super) fn fixture(&self, w: i32, h: i32, banner: Option<&str>) {
        self.block([0, 0, w + 1, h + 1], CANVAS, 0);
        self.label(
            [22, 18, w - 20, 50],
            "DCC Buddy  ·  原生窗口跟随测试",
            20,
            600,
            TEXT,
            false,
        );
        self.label(
            [22, 54, w - 20, 80],
            banner.unwrap_or("独立空白宿主   /   模拟位置   /   未连接企业微信"),
            14,
            400,
            SECONDARY,
            false,
        );
        for (cx, label) in [(w / 5, "工作台"), (w * 4 / 5, "智能机器人")] {
            let r = [cx - 64, h / 2 - 24, cx + 64, h / 2 + 24];
            self.block(r, INSET, 9);
            self.label(r, label, 15, 600, TEXT, true);
        }
    }
}

/// Region ownership is transferred to Windows on successful SetWindowRgn.
pub(super) unsafe fn shape(
    hwnd: windows_sys::Win32::Foundation::HWND,
    scale: f64,
    side: &str,
    offset: i32,
) {
    let s = |n| px(n, scale);
    let l = if side == "left" { 11 } else { 0 };
    let r = if side == "right" { 277 } else { 288 };
    let outline = CreateRoundRectRgn(s(l), 0, s(r) + 1, s(152) + 1, s(24), s(24));
    if side != "window" {
        let (x, tip) = if side == "left" { (13, 0) } else { (275, 288) };
        let points = [
            POINT {
                x: s(x),
                y: s(offset - 10),
            },
            POINT {
                x: s(tip),
                y: s(offset),
            },
            POINT {
                x: s(x),
                y: s(offset + 10),
            },
        ];
        let triangle = CreatePolygonRgn(points.as_ptr(), 3, WINDING);
        CombineRgn(outline, outline, triangle, RGN_OR);
        DeleteObject(triangle);
    }
    if SetWindowRgn(hwnd, outline, 1) == 0 {
        DeleteObject(outline);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bundled_chick_decodes_and_matches_the_pin() {
        use sha2::Digest;
        assert_eq!(pixels().len(), 96 * 96 * 4);
        assert!(
            include_str!("artwork.lock").contains(&format!("{:X}", sha2::Sha256::digest(PORTRAIT)))
        );
    }
}
