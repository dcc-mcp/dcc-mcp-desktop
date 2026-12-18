//! The renderer never authorizes a click. Both entry points use the exact same
//! profile and GuideKit events as the desktop. A timed-out action is never replayed.
use super::{
    native_surface::{self, NativeTarget, Navigation, Placement, Rect, StartAt},
    Action, Mode, Page, Update, SURFACE,
};
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{Receiver, Sender},
    },
    time::{Duration, Instant},
};

type Result<T> = std::result::Result<T, &'static str>;

fn same_layout(a: Placement, b: Placement) -> bool {
    (a.width, a.height, a.scale, a.generation) == (b.width, b.height, b.scale, b.generation)
}

fn translate(rect: Rect, a: Placement, b: Placement) -> Option<Rect> {
    if !same_layout(a, b) {
        return None;
    }
    Some(Rect {
        x: rect.x.checked_sub(a.x)?.checked_add(b.x)?,
        y: rect.y.checked_sub(a.y)?.checked_add(b.y)?,
        ..rect
    })
}

pub(super) async fn choice(rx: &Receiver<Action>, stop: &AtomicBool) -> Result<Action> {
    while !stop.load(Ordering::Acquire) {
        match rx.try_recv() {
            Ok(action) => return Ok(action),
            Err(std::sync::mpsc::TryRecvError::Empty) => {
                tokio::time::sleep(Duration::from_millis(40)).await
            }
            Err(_) => break,
        }
    }
    Err("interrupted")
}

pub(super) struct Driver<'a> {
    pub target: &'a NativeTarget,
    pub stop: &'a AtomicBool,
    pub events: &'a Sender<Update>,
    pub actions: &'a mut Receiver<Action>,
}

impl Driver<'_> {
    pub async fn drive(
        &mut self,
        mut initial: Placement,
        start: StartAt,
        automatic: bool,
        mut confirm: impl FnMut(usize) -> Result<()> + Send,
    ) -> Result<()> {
        let Self {
            target,
            stop,
            events,
            actions,
        } = self;
        let target = *target;
        let stop = *stop;
        let events = *events;
        let send = |message| events.send(message).map_err(|_| "interrupted");
        if stop.load(Ordering::Acquire) {
            return Err("interrupted");
        }
        start.validate(target, automatic)?;
        send(Update::Bind(target.hwnd))?;
        send(Update::Page(Page::step(start.index(), Mode::Tracking)))?;
        send(Update::Frame(Some(initial), None))?;
        // An inventory rectangle can include the DWM frame. Obtain authoritative
        // visible bounds before aligning any reference, not a pixel tolerance.
        if initial.generation.is_none() {
            initial = native_surface::authoritative(&SURFACE, target, initial).await?;
            send(Update::Frame(Some(initial), None))?;
        }
        let mut step = start.index();
        let mut pending_workspace = start == StartAt::Bot;
        let mut anchor = None;
        let mut locate = !automatic;
        let mut sent = false;
        if automatic {
            if !target.navigation {
                return Err("runtimeMissing");
            }
            let outcome =
                native_surface::navigate_from(&SURFACE, target, start, stop, |index, rect| {
                    if stop.load(Ordering::Acquire) {
                        return Err("interrupted");
                    }
                    if index == 1 {
                        confirm(0)?;
                        pending_workspace = false;
                        step = 1;
                    }
                    send(Update::Page(Page::step(index, Mode::Navigating)))?;
                    send(Update::Frame(Some(initial), Some(rect)))
                })
                .await?;
            if stop.load(Ordering::Acquire) {
                return Err("interrupted");
            }
            match outcome {
                Navigation::Hint(index, rect) => {
                    if index == 1 && (step == 0 || pending_workspace) {
                        confirm(0)?;
                        pending_workspace = false;
                        step = 1;
                    }
                    anchor = Some(rect);
                }
                Navigation::Dispatched | Navigation::Uncertain(1) => {
                    // The provider has released this grant. Detach before the
                    // possible private transition and perform no further queries.
                    let mode = if outcome == Navigation::Dispatched {
                        Mode::Delivered
                    } else {
                        Mode::Unknown
                    };
                    send(Update::Detached(Page::step(1, mode)))?;
                    if choice(actions, stop).await? != Action::Proceed {
                        return Err("changed");
                    }
                    return confirm(1);
                }
                Navigation::Uncertain(_) => return Err("uncertain"),
                Navigation::Manual(1) if step == 0 => sent = true,
                Navigation::Manual(_) => {}
            }
        }

        let mut recheck = true;
        loop {
            if stop.load(Ordering::Acquire) {
                return Err("interrupted");
            }
            if locate {
                send(Update::Page(Page::step(step, Mode::Tracking)))?;
                send(Update::Frame(Some(initial), None))?;
                anchor = native_surface::locate_from(&SURFACE, target, start, step).await?;
                // A continuation request alone cannot certify Workbench. Only
                // a scoped robot match within that surface may advance it.
                if pending_workspace && anchor.is_some() {
                    if stop.load(Ordering::Acquire) {
                        return Err("interrupted");
                    }
                    confirm(0)?;
                    pending_workspace = false;
                }
            }
            let mut previous = Some(initial);
            let mut first = true;
            let mut pending = None;
            let mut changed_at = None;
            let seen_anchor = anchor.is_some();

            native_surface::follow(&SURFACE, target, initial, stop, |current| {
                if let Ok(a) = (&mut **actions).try_recv() {
                    if current.is_some() {
                        pending = Some(a);
                        return false;
                    }
                }
                if current == previous && !first {
                    if let Some(p) = current {
                        if !recheck && changed_at.is_none() && anchor.is_some() {
                            recheck = true;
                        }
                        if recheck
                            && changed_at
                                .is_some_and(|t: Instant| t.elapsed() >= Duration::from_millis(300))
                        {
                            pending = Some(Action::Refresh);
                            return false;
                        }
                        // The click reference was consumed and cannot be reused.
                        // Keep a visual hint only while fresh metadata still agrees.
                        if send(Update::Heartbeat(p)).is_err() {
                            return false;
                        }
                    }
                    return true;
                }
                first = false;
                if let Some(p) = current {
                    if previous != current {
                        anchor =
                            previous.and_then(|a| anchor.and_then(|rect| translate(rect, a, p)));
                        if anchor.is_none() && seen_anchor {
                            changed_at = Some(Instant::now());
                        }
                    }
                    initial = p;
                    let mode = if pending_workspace {
                        Mode::Unconfirmed
                    } else if sent {
                        Mode::Sent
                    } else if anchor.is_some() {
                        Mode::Matched
                    } else if seen_anchor {
                        Mode::Stale
                    } else {
                        Mode::Missing
                    };
                    if send(Update::Page(Page::step(step, mode))).is_err() {
                        return false;
                    }
                } else {
                    anchor = None;
                    changed_at = None;
                }
                previous = current;
                send(Update::Frame(current, anchor)).is_ok()
            })
            .await?;
            if stop.load(Ordering::Acquire) {
                return Err("interrupted");
            }
            // A move/restore may refresh a read-only hint once. No automatic
            // retries on refusal, failed transport, or an absent target.
            match pending {
                Some(Action::Proceed) => {
                    if pending_workspace {
                        return Err("incomplete");
                    }
                    confirm(step)?;
                    if step == 1 {
                        return Ok(());
                    }
                    step = 1;
                    sent = false;
                    recheck = true;
                }
                Some(Action::Locate) => recheck = true,
                Some(Action::Refresh) => recheck = false,
                Some(Action::OpenApp | Action::Recheck | Action::Resume) | None => {
                    return Err("changed")
                }
            }
            locate = true;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn translating_an_anchor_requires_the_same_layout_and_generation() {
        let p = Placement {
            x: -1900,
            y: -35,
            width: 1590,
            height: 900,
            scale: 1.5,
            generation: Some([7; 32]),
        };
        let r = Rect {
            x: -1850,
            y: 200,
            width: 70,
            height: 30,
        };
        let moved = Placement {
            x: -1800,
            y: 5,
            ..p
        };
        assert_eq!(
            translate(r, p, moved),
            Some(Rect {
                x: -1750,
                y: 240,
                ..r
            })
        );
        assert_eq!(translate(r, p, Placement { scale: 2., ..p }), None);
        assert_eq!(
            translate(
                r,
                p,
                Placement {
                    generation: Some([8; 32]),
                    ..p
                }
            ),
            None
        );
        assert_eq!(translate(r, p, Placement { width: 1600, ..p }), None);
    }
}
