//! The renderer never authorizes a click. Both entry points use the exact same
//! profile and GuideKit events as the desktop. A timed-out action is never replayed.
use super::native_surface::region::{self, Limit, Outcome, Selection};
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

fn translate(rect: Rect, a: Placement, b: Placement, one_shot_region: bool) -> Option<Rect> {
    // A confirmed region applies only to its original physical frame.
    if (one_shot_region && a != b) || !same_layout(a, b) {
        return None;
    }
    Some(Rect {
        x: rect.x.checked_sub(a.x)?.checked_add(b.x)?,
        y: rect.y.checked_sub(a.y)?.checked_add(b.y)?,
        ..rect
    })
}

// Waiting for the application list holds only a window-state lease. A move
// may carry a hint, but can never carry an approval or an input reference.
struct WorkbenchPrompt {
    frame: Option<Placement>,
    anchor: Option<Rect>,
    first: bool,
}

impl WorkbenchPrompt {
    fn new(frame: Placement, anchor: Option<Rect>) -> Self {
        Self {
            frame: Some(frame),
            anchor,
            first: true,
        }
    }

    fn update(
        &mut self,
        current: Option<Placement>,
        action: Option<Action>,
        mode: Mode,
        mut send: impl FnMut(Update) -> Result<()>,
    ) -> Result<Option<Placement>> {
        // The adapter already checks the original HWND and native generation
        // on every sample, including while hidden. Drop commands queued against
        // the prior layout. Restoration must never resume a pending action.
        if self.first || current != self.frame {
            self.first = false;
            self.anchor = match (self.frame, current, self.anchor) {
                (Some(before), Some(after), Some(hint)) => translate(hint, before, after, false),
                _ => None,
            };
            self.frame = current;
            if current.is_some() {
                send(Update::Page(Page::step(0, mode)))?;
            }
            send(Update::Frame(current, self.anchor))?;
        } else if let Some(p) = current {
            match action {
                Some(Action::Proceed) => return Ok(Some(p)),
                Some(_) => return Err("interrupted"),
                None => send(Update::Heartbeat(p))?,
            }
        }
        Ok(None)
    }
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

/// The explicit rail path is never a fallback after an app or UIA refusal.
/// It ends its own scope before the caller can consider an app-area request.
pub(super) async fn open_workbench(
    target: &NativeTarget,
    initial: Placement,
    stop: &AtomicBool,
    events: &Sender<Update>,
) -> Result<Placement> {
    use super::diagnostics::{record, Stage};
    use native_surface::automatic::{self, Destination, Outcome};
    if stop.load(Ordering::Acquire) {
        return Err("interrupted");
    }
    events
        .send(Update::Bind(target.hwnd))
        .map_err(|_| "interrupted")?;
    let frame = native_surface::authoritative(&SURFACE, target, initial).await?;
    if initial.generation.is_some() && frame != initial {
        return Err("changed");
    }
    record(Stage::RailLookup);
    let result = automatic::open(&SURFACE, target, frame, stop, Destination::Rail, |cue| {
        super::presentation::present(events, target, frame, stop, cue)
    })
    .await;
    match result {
        Ok(Outcome::Dispatched) => {
            record(Stage::WorkbenchDelivered);
            Ok(frame)
        }
        Ok(Outcome::Hint(rect)) => {
            // A highlighted entry may be pointed out, never clicked again.
            // No provider reference remains. The panel gets its own proof.
            events
                .send(Update::Page(Page::highlighted_workbench()))
                .map_err(|_| "interrupted")?;
            events
                .send(Update::Frame(Some(frame), Some(rect)))
                .map_err(|_| "interrupted")?;
            record(Stage::WorkbenchHighlighted);
            let since = Instant::now();
            let mut shown = false;
            native_surface::follow(&SURFACE, target, frame, stop, |current| {
                if current != Some(frame) || stop.load(Ordering::Acquire) {
                    return false;
                }
                shown = since.elapsed() >= Duration::from_millis(1050);
                !shown && events.send(Update::Heartbeat(frame)).is_ok()
            })
            .await?;
            events
                .send(Update::Frame(None, None))
                .map_err(|_| "interrupted")?;
            if !shown || stop.load(Ordering::Acquire) {
                return Err("interrupted");
            }
            Ok(frame)
        }
        Ok(_)
        | Err("autoArea" | "autoCards" | "autoUnavailable" | "autoMissing" | "autoAmbiguous") => {
            Err("railUnverified")
        }
        Err(code) => Err(code),
    }
}

pub(super) struct Driver<'a> {
    pub target: &'a NativeTarget,
    pub panel: bool,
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
            panel,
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
        let automatic_bot = automatic && (start == StartAt::Bot || target.workbench_auto);
        if !automatic_bot {
            send(Update::Frame(Some(initial), None))?;
        }
        // Do the first generation-bound check before opening the automatic
        // task. Bind already hid the bootstrap UI. There is no target yet and
        // no reason to subscribe to a second grant while starting the first.
        if initial.generation.is_none() || automatic_bot {
            use super::diagnostics::{record, Stage};
            record(Stage::FrameChecking);
            let current = native_surface::authoritative(&SURFACE, target, initial).await?;
            if initial.generation.is_some() && current != initial {
                record(Stage::FrameGeometryChanged);
                return Err("changed");
            }
            initial = current;
            record(Stage::FrameConfirmed);
            if !automatic_bot {
                send(Update::Frame(Some(initial), None))?;
            }
        }
        let start = if automatic_bot && start == StartAt::Workspace {
            use native_surface::workbench::{self, Next};
            let route = workbench::enter(&SURFACE, target, initial, stop, |cue| {
                super::presentation::present(events, target, initial, stop, cue)
            })
            .await?;
            if stop.load(Ordering::Acquire) {
                return Err("interrupted");
            }
            match route {
                Next::CheckBot | Next::Delivered => {}
                Next::Manual(_) | Next::InputActive => {
                    let (mode, anchor) = if let Next::Manual(anchor) = route {
                        (Mode::CheckWorkbench, anchor)
                    } else {
                        (Mode::InputActive, None)
                    };
                    // The button requests a new scoped workbench check only.
                    // It cannot submit a GuideKit fact or authorize a click.
                    let mut prompt = WorkbenchPrompt::new(initial, anchor);
                    let mut choice = Err("interrupted");
                    native_surface::follow(&SURFACE, target, initial, stop, |current| {
                        if stop.load(Ordering::Acquire) {
                            return false;
                        }
                        let mut queued = (&mut **actions).try_iter();
                        let action = queued.next();
                        if queued.next().is_some() {
                            return false;
                        }
                        match prompt.update(current, action, mode, send) {
                            Ok(None) => return true,
                            Ok(Some(frame)) => choice = Ok(frame),
                            Err(code) => choice = Err(code),
                        }
                        false
                    })
                    .await?;
                    initial = choice?;
                }
                Next::LocateWorkbench => return Err("protocol"),
            }
            if stop.load(Ordering::Acquire) {
                return Err("interrupted");
            }
            let current = native_surface::authoritative(&SURFACE, target, initial).await?;
            if current != initial {
                return Err("changed");
            }
            send(Update::Page(Page::step(1, Mode::Tracking)))?;
            StartAt::Bot
        } else {
            start
        };
        let mut step = start.index();
        let mut pending_workspace = start == StartAt::Bot;
        let mut anchor = None;
        let mut locate = !automatic;
        let mut sent = false;
        let mut area_mode = Mode::AreaMissing;
        if automatic_bot {
            // Both a confirmed continuation and an automatic first step feed
            // the same independent one-use Smart Bot operation below.
            locate = true;
        } else if automatic {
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
        let mut area_hint = false;
        let region_enabled =
            !automatic && start == StartAt::Bot && target.workbench_region && target.navigation_bot;
        loop {
            if stop.load(Ordering::Acquire) {
                return Err("interrupted");
            }
            if locate && automatic_bot && pending_workspace {
                // Only the explicit Retry control can enter this branch.
                // A new attempt may never recycle the previous bot grant.
                use native_surface::automatic::{self, Outcome};
                let destination = if *panel {
                    automatic::Destination::Panel
                } else {
                    automatic::Destination::Apps {
                        confirmation: target.workbench_auto_consent,
                    }
                };
                match automatic::open(&SURFACE, target, initial, stop, destination, |cue| {
                    super::presentation::present(events, target, initial, stop, cue)
                })
                .await?
                {
                    Outcome::Dispatched => {
                        if stop.load(Ordering::Acquire) {
                            return Err("interrupted");
                        }
                        super::diagnostics::record(super::diagnostics::Stage::Dispatched);
                        confirm(0)?;
                        return confirm(1);
                    }
                    Outcome::Hint(rect) => {
                        if stop.load(Ordering::Acquire) {
                            return Err("interrupted");
                        }
                        confirm(0)?;
                        pending_workspace = false;
                        anchor = Some(rect);
                    }
                    Outcome::Missing => area_mode = Mode::AutoMissing,
                    Outcome::Ambiguous => area_mode = Mode::AutoAmbiguous,
                }
                locate = false;
            }
            if locate {
                area_hint = false;
                area_mode = Mode::AreaMissing;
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
                        if !area_hint && !recheck && changed_at.is_none() && anchor.is_some() {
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
                        anchor = previous
                            .and_then(|a| anchor.and_then(|rect| translate(rect, a, p, area_hint)));
                        if anchor.is_none() && seen_anchor {
                            changed_at = Some(Instant::now());
                        }
                    }
                    initial = p;
                    let mode = if pending_workspace {
                        if region_enabled || automatic_bot {
                            area_mode
                        } else {
                            Mode::Unconfirmed
                        }
                    } else if area_hint && anchor.is_some() {
                        Mode::AreaMatched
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
                Some(Action::Area) if pending_workspace && region_enabled => {
                    send(Update::Page(Page::step(1, Mode::AreaChoosing)))?;
                    let result = region::locate(&SURFACE, target, initial, stop, |limit| {
                        select_once(target, initial, stop, events, limit)
                    })
                    .await?;
                    if stop.load(Ordering::Acquire) {
                        return Err("interrupted");
                    }
                    anchor = None;
                    area_mode = match result {
                        Outcome::Hint(rect) => {
                            // A display hint proves only the entry in the explicitly
                            // selected area. It can never become an input reference.
                            confirm(0)?;
                            pending_workspace = false;
                            anchor = Some(rect);
                            area_hint = true;
                            Mode::AreaMatched
                        }
                        Outcome::Cancelled => Mode::AreaCancelled,
                        Outcome::Expired => Mode::AreaExpired,
                        Outcome::Missing => Mode::AreaMissing,
                        Outcome::Ambiguous => Mode::AreaAmbiguous,
                    };
                    // No recapture on change, timeout, cancellation or restoration.
                    recheck = false;
                    locate = false;
                    continue;
                }
                Some(Action::Locate) => recheck = true,
                Some(Action::Refresh) => recheck = false,
                Some(Action::OpenApp | Action::Recheck | Action::Resume | Action::Area) | None => {
                    return Err("changed")
                }
            }
            locate = true;
        }
    }
}

// Retain a separate state-only lease during selection. Drop the pending
// acknowledgement on any loss of foreground or change of frame/generation.
async fn select_once(
    target: &NativeTarget,
    frame: Placement,
    stop: &AtomicBool,
    events: &Sender<Update>,
    limit: Limit,
) -> Result<Selection> {
    if super::selector::viewport(frame, limit).is_none() {
        return Ok(Selection::Cancelled);
    }
    let (tx, mut rx) = tokio::sync::oneshot::channel();
    let mut prompt = Some(super::selector::Prompt {
        frame,
        limit,
        owner: target.hwnd,
        reply: tx,
    });
    let mut decision = Selection::Cancelled;
    let mut hide_confirmed = None;
    let mut rejected = false;
    native_surface::follow(&SURFACE, target, frame, stop, |current| {
        if current != Some(frame) || stop.load(Ordering::Acquire) {
            rejected = true;
            return false;
        }
        if Instant::now() >= limit.deadline {
            decision = Selection::Expired;
            return false;
        }
        if let Some(p) = prompt.take() {
            if events.send(Update::Select(p)).is_err() {
                return false;
            }
        }
        if events.send(Update::Heartbeat(frame)).is_err() {
            return false;
        }
        if let Some(choice) = hide_confirmed.take() {
            decision = choice;
            return false;
        }
        match rx.try_recv() {
            Ok(s @ Selection::Confirmed(_)) => {
                // The renderer has destroyed the selector. Require another
                // exact foreground sample before submitting the rectangle.
                hide_confirmed = Some(s);
                true
            }
            Ok(s) => {
                decision = s;
                false
            }
            Err(tokio::sync::oneshot::error::TryRecvError::Empty) => true,
            Err(_) => false,
        }
    })
    .await?;
    drop(rx);
    if stop.load(Ordering::Acquire) {
        return Err("interrupted");
    }
    if rejected {
        return Ok(Selection::Cancelled);
    }
    Ok(decision)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn passive_first_step_follows_moves_and_discards_approvals_across_restore() {
        let frame = Placement {
            x: 14,
            y: 10,
            width: 1280,
            height: 810,
            scale: 1.5,
            generation: Some([9; 32]),
        };
        let hint = Rect {
            x: 35,
            y: 280,
            width: 60,
            height: 42,
        };
        let moved = Placement {
            x: -1600,
            y: 40,
            ..frame
        };
        let resized = Placement {
            width: 1050,
            scale: 1.25,
            ..moved
        };
        let mut prompt = WorkbenchPrompt::new(frame, Some(hint));
        let mut frames = Vec::new();
        let mut send = |update| {
            match update {
                Update::Frame(p, r) => frames.push((p, r)),
                Update::Page(page) => assert_eq!(page.step, Some(0)),
                Update::Heartbeat(_) => (),
                _ => panic!("unexpected request from the passive prompt"),
            }
            Ok(())
        };
        let mode = Mode::CheckWorkbench;
        for current in [
            Some(frame),
            Some(moved),
            None,
            None,
            Some(moved),
            Some(resized),
        ] {
            assert_eq!(
                prompt.update(current, Some(Action::Proceed), mode, &mut send),
                Ok(None)
            );
        }
        assert_eq!(
            prompt.update(Some(resized), None, mode, &mut send),
            Ok(None)
        );
        assert_eq!(
            prompt.update(Some(resized), Some(Action::Proceed), mode, &mut send),
            Ok(Some(resized))
        );
        assert_eq!(frames.len(), 5);
        assert_eq!(
            frames[1],
            (
                Some(moved),
                Some(Rect {
                    x: -1579,
                    y: 310,
                    ..hint
                })
            )
        );
        assert_eq!(frames[2], (None, None));
        assert_eq!(frames[3], (Some(moved), None));
        assert_eq!(frames[4], (Some(resized), None));
    }

    #[test]
    fn active_input_never_offers_a_rectangle_or_resumes_after_a_hidden_click() {
        let p = Placement {
            x: 0,
            y: 0,
            width: 990,
            height: 611,
            scale: 1.,
            generation: Some([8; 32]),
        };
        let mut prompt = WorkbenchPrompt::new(p, None);
        let mut send = |event| {
            match event {
                Update::Page(page) => assert_eq!(page.mode, Mode::InputActive),
                Update::Frame(_, None) | Update::Heartbeat(_) => (),
                _ => panic!("unverified target"),
            }
            Ok(())
        };
        for current in [None, Some(p), None, Some(p)] {
            assert_eq!(
                prompt.update(current, Some(Action::Proceed), Mode::InputActive, &mut send),
                Ok(None)
            );
        }
        assert_eq!(
            prompt.update(Some(p), Some(Action::Refresh), Mode::InputActive, &mut send),
            Err("interrupted")
        );
    }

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
        assert_eq!(translate(r, p, moved, true), None);
        assert_eq!(translate(r, p, p, true), Some(r));
        assert_eq!(
            translate(r, p, moved, false),
            Some(Rect {
                x: -1750,
                y: 240,
                ..r
            })
        );
        assert_eq!(translate(r, p, Placement { scale: 2., ..p }, false), None);
        assert_eq!(
            translate(
                r,
                p,
                Placement {
                    generation: Some([8; 32]),
                    ..p
                },
                false
            ),
            None
        );
        assert_eq!(translate(r, p, Placement { width: 1600, ..p }, false), None);
    }
}
