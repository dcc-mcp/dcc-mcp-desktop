//! A user-supplied, presentation-only point. No driver command can carry it.
use super::{coach::Mark, Mode, Page, Placement, Rect};

pub(super) const HANDLE: [i32; 4] = [143, 5, 236, 30];

#[derive(Clone, Copy)]
pub(super) struct Drag {
    pub start: (i32, i32),
    pub offset: (i32, i32),
}

#[derive(Default)]
pub(super) struct Marker {
    step: Option<usize>,
    frame: Option<Placement>,
    mark: Option<Mark>,
    drag: Option<Drag>,
}

impl Marker {
    pub fn available(page: &Page) -> bool {
        page.mode == Mode::Missing && page.step.is_some()
    }

    pub fn bind(&mut self, page: &Page, frame: Option<Placement>, anchor: Option<Rect>) {
        if !Self::available(page) || anchor.is_some() || frame.is_none() {
            self.clear();
            return;
        }
        if self.step != page.step {
            self.clear();
        }
        if self.frame != frame {
            self.drag = None
        }
        self.step = page.step;
        self.frame = frame;
        if self.point().is_none() {
            self.mark = None
        }
    }

    pub fn clear(&mut self) {
        *self = Self::default();
    }

    pub fn begin(
        &mut self,
        page: &Page,
        local: (i32, i32),
        desktop: (i32, i32),
        scale: f64,
    ) -> bool {
        if !Self::available(page)
            || page.step != self.step
            || self.drag.is_some()
            || self.frame.is_none()
        {
            return false;
        }
        let [l, t, r, b] = HANDLE.map(|n| super::paint::px(n, scale));
        if !(l..r).contains(&local.0) || !(t..b).contains(&local.1) {
            return false;
        }
        self.drag = Some(Drag {
            start: desktop,
            offset: local,
        });
        true
    }

    pub fn drag(&self) -> Option<Drag> {
        self.drag
    }

    pub fn cancel(&mut self) -> bool {
        self.drag.take().is_some()
    }

    pub fn end(&mut self, point: (i32, i32)) -> bool {
        let Some(drag) = self.drag.take() else {
            return false;
        };
        if point
            .0
            .abs_diff(drag.start.0)
            .max(point.1.abs_diff(drag.start.1))
            < 5
        {
            return false;
        }
        let Some(frame) = self.frame else {
            return false;
        };
        let Ok(mark) = Mark::new(frame, point.0, point.1) else {
            return false;
        };
        self.mark = Some(mark);
        true
    }
    pub fn inside(&self, x: i32, y: i32) -> bool {
        self.frame.is_some_and(|p| Mark::new(p, x, y).is_ok())
    }
    pub fn frame(&self) -> Option<Placement> {
        self.frame
    }
    pub fn point(&self) -> Option<Rect> {
        self.mark?.resolve(self.frame?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn frame() -> Placement {
        Placement {
            x: -1650,
            y: -500,
            width: 1500,
            height: 900,
            scale: 1.5,
            generation: Some([1; 32]),
        }
    }
    fn marked() -> Marker {
        let mut mark = Marker::default();
        let page = Page::step(0, Mode::Missing);
        mark.bind(&page, Some(frame()), None);
        assert!(!mark.begin(&page, (10, 10), (-400, -250), 1.5));
        assert!(mark.begin(&page, (245, 24), (-400, -250), 1.5));
        assert!(mark.end((-1500, -120)));
        mark
    }
    #[test]
    fn accepts_only_handle_drags_and_never_a_click_or_out_of_bounds_drop() {
        let mut m = Marker::default();
        let page = Page::step(1, Mode::Missing);
        m.bind(&page, Some(frame()), None);
        assert!(!m.end((-1500, -120)));
        for pos in [(-400, -250), (0, -120), (-500, 600)] {
            assert!(m.begin(&page, (245, 24), (-400, -250), 1.5));
            assert!(!m.end(pos));
            assert!(m.point().is_none());
        }
        assert!(m.begin(&page, (245, 24), (-400, -250), 1.5));
        assert!(m.cancel());
        assert!(!m.end((-1500, -120)));
    }
    #[test]
    fn mark_expires_on_focus_loss_reflow_dpi_or_replacement() {
        let page = Page::step(0, Mode::Missing);
        for p in [
            None,
            Some(Placement {
                width: 1240,
                ..frame()
            }),
            Some(Placement {
                scale: 2.,
                ..frame()
            }),
            Some(Placement {
                generation: Some([2; 32]),
                ..frame()
            }),
        ] {
            let mut m = marked();
            m.bind(&page, p, None);
            assert!(m.point().is_none());
            m.bind(&page, Some(frame()), None);
            assert!(m.point().is_none());
        }
        let mut m = marked();
        m.bind(
            &page,
            Some(Placement {
                x: -1550,
                ..frame()
            }),
            None,
        );
        assert_eq!(m.point().unwrap().x, -1400);
    }
    #[test]
    fn step_change_discards_the_marker_even_when_the_window_did_not_move() {
        let mut state = marked();
        state.bind(&Page::step(1, Mode::Missing), Some(frame()), None);
        assert!(state.point().is_none());
        assert!(!state.begin(&Page::step(0, Mode::Missing), (244, 24), (-380, 54), 1.5));
        assert!(state.begin(&Page::step(1, Mode::Missing), (244, 24), (-380, 54), 1.5));
        state.bind(&Page::step(0, Mode::Missing), Some(frame()), None);
        assert!(!state.end((-1600, 20)));
    }

    #[test]
    fn marking_is_never_available_while_navigating_or_after_delivery() {
        for mode in [
            Mode::Navigating,
            Mode::Tracking,
            Mode::Delivered,
            Mode::Sent,
            Mode::Unknown,
            Mode::Matched,
            Mode::Return,
            Mode::Stopped,
            Mode::Stale,
        ] {
            let mut m = marked();
            let page = Page::step(0, mode);
            m.bind(&page, Some(frame()), None);
            assert!(!m.begin(&page, (245, 24), (-400, -250), 1.5));
            assert!(m.point().is_none())
        }
        assert!(!Marker::available(&Page::error("navigationRefused")));
    }
}
