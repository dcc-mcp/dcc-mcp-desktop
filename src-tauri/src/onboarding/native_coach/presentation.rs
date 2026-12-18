//! One-way requests to the native renderer. Only an actual paint, followed by
//! the provider's independent receipt, may start the exit interval.
use super::{
    diagnostics::{self, Stage},
    native_surface::{
        self,
        automatic::{Cue, MIN_VISIBLE},
        NativeTarget, Placement,
    },
    Update, SURFACE,
};
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::Sender,
    },
    time::{Duration, Instant},
};
use tokio::sync::oneshot;

type Result<T> = std::result::Result<T, &'static str>;

pub(super) struct Request {
    pub owner: u64,
    pub frame: Placement,
    pub cue: Cue,
    pub reply: oneshot::Sender<Result<u64>>,
}

pub(super) async fn arm(
    events: &Sender<Update>,
    page: super::Page,
    stop: &AtomicBool,
) -> Result<()> {
    if stop.load(Ordering::Acquire) {
        return Err("interrupted");
    }
    let (tx, rx) = oneshot::channel();
    events
        .send(Update::Arm(page, tx))
        .map_err(|_| "interrupted")?;
    if !tokio::time::timeout(Duration::from_secs(2), rx)
        .await
        .map_err(|_| "cueUnavailable")?
        .map_err(|_| "interrupted")?
    {
        return Err("cueUnavailable");
    }
    let until = Instant::now() + Duration::from_millis(1250);
    while Instant::now() < until {
        if stop.load(Ordering::Acquire) {
            return Err("interrupted");
        }
        tokio::time::sleep(Duration::from_millis(35)).await;
    }
    if stop.load(Ordering::Acquire) {
        return Err("interrupted");
    }
    Ok(())
}

async fn render(
    events: &Sender<Update>,
    request: Cue,
    owner: u64,
    frame: Placement,
    stop: &AtomicBool,
) -> Result<u64> {
    if stop.load(Ordering::Acquire) {
        return Err("interrupted");
    }
    let (tx, rx) = oneshot::channel();
    events
        .send(Update::Present(Request {
            owner,
            frame,
            cue: request,
            reply: tx,
        }))
        .map_err(|_| "interrupted")?;
    let result = tokio::time::timeout(Duration::from_millis(800), rx)
        .await
        .map_err(|_| "cueUnavailable")?
        .map_err(|_| "interrupted")??;
    if stop.load(Ordering::Acquire) {
        return Err("interrupted");
    }
    Ok(result)
}

fn visible_interval(
    initial: Placement,
    current: Option<Placement>,
    elapsed: Duration,
    stop: &AtomicBool,
) -> Result<bool> {
    if stop.load(Ordering::Acquire) {
        return Err("interrupted");
    }
    if current != Some(initial) {
        diagnostics::record(if current.is_some() {
            Stage::FrameGeometryChanged
        } else {
            Stage::ForegroundLost
        });
        return Err("changed");
    }
    Ok(elapsed >= MIN_VISIBLE)
}

pub(super) async fn present(
    events: &Sender<Update>,
    target: &NativeTarget,
    frame: Placement,
    stop: &AtomicBool,
    cue: Cue,
) -> Result<u64> {
    if let Cue::AwaitOffer(handle, deadline, done) = &cue {
        let mut result = Err("interrupted");
        native_surface::follow(&SURFACE, target, frame, stop, |current| {
            if current != Some(frame) || stop.load(Ordering::Acquire) {
                result = Err("changed");
                return false;
            }
            if Instant::now() >= *deadline {
                result = Err("autoExpired");
                return false;
            }
            if done.load(Ordering::Acquire) {
                result = Ok(*handle);
                return false;
            }
            events.send(Update::Heartbeat(frame)).is_ok()
        })
        .await?;
        if result.is_err() {
            // Withdraw consent UI immediately. A subsequent provider response
            // can never revive an interrupted confirmation.
            let _ = events.send(Update::Frame(None, None));
        }
        return result;
    }
    if let Cue::Hold(handle) = cue {
        // This state-only lease cannot locate, capture or send input. Finish
        // and release it before the single-purpose provider can dispatch.
        let since = Instant::now();
        let mut complete = Err("interrupted");
        native_surface::follow(
            &SURFACE,
            target,
            frame,
            stop,
            |current| match visible_interval(frame, current, since.elapsed(), stop) {
                Ok(false) => events.send(Update::Heartbeat(frame)).is_ok(),
                outcome => {
                    complete = outcome.map(|_| ());
                    false
                }
            },
        )
        .await?;
        complete?;
        return Ok(handle);
    } else if matches!(cue, Cue::Workspace(_) | Cue::Point(_) | Cue::Offer(..)) {
        diagnostics::record(Stage::FrameChecking);
        if native_surface::authoritative(&SURFACE, target, frame).await? != frame {
            diagnostics::record(Stage::FrameGeometryChanged);
            return Err("changed");
        }
        diagnostics::record(Stage::FrameConfirmed);
    }
    if matches!(cue, Cue::Withdraw(_)) {
        diagnostics::record(Stage::CueProven)
    }
    let hwnd = render(events, cue.clone(), target.hwnd, frame, stop).await?;
    match cue {
        Cue::Point(_) | Cue::Workspace(_) => diagnostics::record(Stage::CuePainted),
        Cue::Withdraw(_) => diagnostics::record(Stage::CueWithdrawn),
        Cue::Offer(..) => diagnostics::record(Stage::PendingConsent),
        Cue::Clear => diagnostics::record(Stage::ClearedForLookup),
        Cue::Hold(_) | Cue::CloseOffer(_) | Cue::AwaitOffer(..) => {}
    }
    Ok(hwnd)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn one_display_interval_requires_the_original_foreground_and_generation() {
        let base = Placement {
            x: -505,
            y: 80,
            width: 940,
            height: 680,
            scale: 1.5,
            generation: Some([1; 32]),
        };
        let stop = AtomicBool::new(false);
        assert_eq!(
            visible_interval(
                base,
                Some(base),
                MIN_VISIBLE - Duration::from_millis(1),
                &stop
            ),
            Ok(false)
        );
        assert_eq!(
            visible_interval(base, Some(base), MIN_VISIBLE, &stop),
            Ok(true)
        );
        for observed in [
            None,
            Some(Placement { x: -500, ..base }),
            Some(Placement { scale: 2., ..base }),
            Some(Placement {
                generation: Some([2; 32]),
                ..base
            }),
        ] {
            assert_eq!(
                visible_interval(base, observed, MIN_VISIBLE, &stop),
                Err("changed")
            );
        }
        stop.store(true, Ordering::Release);
        assert_eq!(
            visible_interval(base, Some(base), MIN_VISIBLE, &stop),
            Err("interrupted")
        );
    }

    #[tokio::test]
    async fn a_queued_page_or_a_cancelled_paint_is_not_a_receipt() {
        let (tx, rx) = std::sync::mpsc::channel();
        let stop = AtomicBool::new(false);
        let frame = Placement {
            x: 0,
            y: 0,
            width: 800,
            height: 600,
            scale: 1.,
            generation: Some([6; 32]),
        };
        let draw = render(&tx, Cue::Clear, 12, frame, &stop);
        tokio::pin!(draw);
        tokio::select! {
            biased;
            _=&mut draw=>panic!("completed before renderer response"),
            _=tokio::task::yield_now()=>{}
        }
        let Update::Present(req) = rx.try_recv().unwrap() else {
            panic!("unexpected renderer request")
        };
        stop.store(true, Ordering::Release);
        assert!(req.reply.send(Ok(13)).is_ok());
        assert_eq!(draw.await, Err("interrupted"));
        assert_eq!(
            render(&tx, Cue::Clear, 12, frame, &stop).await,
            Err("interrupted")
        );
        assert!(rx.try_recv().is_err());
    }
}
