//! Match the native companion's lifetime to the original GuideKit handoff.
use super::{diagnostics, Attempt};
use std::{
    future::Future,
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};

type Result<T> = std::result::Result<T, &'static str>;

pub(super) fn for_attempt(a: &Attempt) -> Result<Instant> {
    let elapsed = a
        .runtime
        .binding()
        .expires_at
        .and_then(|end| end.checked_sub(a.epoch))
        .ok_or("expired")?;
    a.started
        .checked_add(Duration::from_millis(elapsed))
        .ok_or("expired")
}

/// Signal existing cancellation paths and await provider cleanup. Dropping a
/// pending navigation future could lose the only receipt for an in-flight call.
pub(super) async fn run(
    end: Instant,
    stop: &AtomicBool,
    work: impl Future<Output = Result<()>>,
) -> Result<()> {
    let expire = || {
        stop.store(true, Ordering::Release);
        diagnostics::record(diagnostics::Stage::Expired);
    };
    if stop.load(Ordering::Acquire) {
        return Err("interrupted");
    }
    if Instant::now() >= end {
        expire();
        return Err("expired");
    }
    tokio::pin!(work);
    tokio::select! {
        biased;
        _ = tokio::time::sleep_until(end.into()) => {
            expire();
            match work.await {
                Err(code @ ("cleanup" | "uncertain")) => Err(code),
                _ => Err("expired"),
            }
        }
        result = &mut work => result,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::onboarding::native_surface::NativeTarget;

    #[test]
    fn progress_cannot_renew_the_original_handoff() {
        let mut a = Attempt::new(Some(NativeTarget::fixture())).unwrap();
        assert_eq!(for_attempt(&a), Err("expired"));
        a.arrived().unwrap();
        let end = for_attempt(&a).unwrap();
        assert!(end > Instant::now());
        super::super::advance(&mut a, 0).unwrap();
        super::super::advance(&mut a, 1).unwrap();
        assert_eq!(for_attempt(&a), Ok(end));
        a.returned().unwrap();
        assert_eq!(for_attempt(&a), Err("expired"));
    }

    #[tokio::test]
    async fn expired_session_does_not_poll_a_ready_action() {
        let stop = AtomicBool::new(false);
        let result = run(Instant::now(), &stop, async {
            panic!("expired action reached the provider")
        })
        .await;
        assert_eq!(result, Err("expired"));
        assert!(stop.load(Ordering::Acquire));
    }

    #[tokio::test]
    async fn timeout_drains_the_lease_and_preserves_uncertain_results() {
        for (code, expected) in [
            ("interrupted", "expired"),
            ("cleanup", "cleanup"),
            ("uncertain", "uncertain"),
        ] {
            let stop = AtomicBool::new(false);
            let mut released = false;
            let result = run(Instant::now() + Duration::from_millis(15), &stop, async {
                while !stop.load(Ordering::Acquire) {
                    tokio::time::sleep(Duration::from_millis(1)).await;
                }
                released = true;
                Err(code)
            })
            .await;
            assert_eq!(result, Err(expected));
            assert!(released);
        }
    }
}
