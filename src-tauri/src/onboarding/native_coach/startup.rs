//! Discovery and launching are separate user decisions. Neither is a navigation grant.
use super::{
    driver,
    native_surface::{self, NativeTarget},
    Action, Page, Update, SURFACE,
};
use std::{
    future::Future,
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{Receiver, Sender},
    },
};

type Result<T> = std::result::Result<T, &'static str>;

#[derive(Clone, Copy, Debug, PartialEq)]
enum Request {
    Inspect,
    Launch,
}

pub(super) fn navigation_choice(action: Action, capable: bool) -> Result<bool> {
    match action {
        Action::Proceed => Ok(capable),
        Action::Locate => Ok(false),
        _ => Err("changed"),
    }
}

pub(super) async fn resolve(
    tx: &Sender<Update>,
    actions: &Receiver<Action>,
    cancel: &AtomicBool,
    exact: bool,
) -> Result<NativeTarget> {
    acquire(
        tx,
        actions,
        cancel,
        exact,
        |request| async move {
            match request {
                Request::Inspect => native_surface::discover(&SURFACE).await,
                Request::Launch => native_surface::launch(&SURFACE, Some(cancel)).await,
            }
        },
        || native_surface::launch_candidate(&SURFACE).map(drop),
    )
    .await
}

async fn acquire<F, Fut>(
    tx: &Sender<Update>,
    actions: &Receiver<Action>,
    cancel: &AtomicBool,
    exact: bool,
    mut request: F,
    check_installation: impl Fn() -> Result<()>,
) -> Result<NativeTarget>
where
    F: FnMut(Request) -> Fut,
    Fut: Future<Output = Result<NativeTarget>>,
{
    let mut next = Request::Inspect;
    let mut attempted = false;
    loop {
        if cancel.load(Ordering::Acquire) {
            return Err("interrupted");
        }
        let failure = match request(next).await {
            Ok(target) => return Ok(target),
            // A direct launch is bound to the previously reported instance.
            // A new process could not satisfy that approval.
            Err(reason) if exact => return Err(reason),
            Err(reason) => reason,
        };
        if cancel.load(Ordering::Acquire) {
            return Err("interrupted");
        }
        let page = match failure {
            "notRunning" if !attempted => match check_installation() {
                Ok(()) => Page::launch(),
                Err(reason @ ("tray" | "installation")) => Page::recover(reason),
                Err(reason) => return Err(reason),
            },
            "notRunning" => Page::recover("login"),
            "tray" | "login" | "ambiguous" | "installation" | "runtimeMissing" => {
                Page::recover(failure)
            }
            _ => return Err(failure),
        };
        let required = page.primary_action();
        tx.send(Update::Page(page)).map_err(|_| "changed")?;
        if driver::choice(actions, cancel).await? != required {
            return Err("changed");
        }
        next = match required {
            Action::OpenApp if !attempted => {
                attempted = true;
                tx.send(Update::Page(Page::launching()))
                    .map_err(|_| "changed")?;
                Request::Launch
            }
            Action::Recheck => Request::Inspect,
            _ => return Err("changed"),
        };
    }
}

#[cfg(test)]
mod tests {
    use super::super::{
        language::{self, Locale},
        Mode,
    };
    use super::*;
    use std::{future::ready, sync::mpsc};

    #[tokio::test]
    async fn launch_needs_a_distinct_press_and_reports_the_new_binding() {
        let (tx, rx) = mpsc::channel();
        let (cmd, actions) = mpsc::channel();
        let stop = AtomicBool::new(false);
        let mut calls = Vec::new();
        cmd.send(Action::OpenApp).unwrap();
        let t = acquire(
            &tx,
            &actions,
            &stop,
            false,
            |op| {
                calls.push(op);
                ready(if op == Request::Inspect {
                    Err("notRunning")
                } else {
                    Ok(NativeTarget::fixture())
                })
            },
            || Ok(()),
        )
        .await
        .unwrap();
        assert_eq!(calls, [Request::Inspect, Request::Launch]);
        assert!(matches!(rx.recv().unwrap(),Update::Page(p) if p.mode==Mode::OfferLaunch));
        assert!(matches!(rx.recv().unwrap(),Update::Page(p) if p.mode==Mode::Waiting));
        let report = Page::binding(&t);
        assert!(report.body.contains("PID=17") && report.body.contains("HWND=123"));
        assert!(navigation_choice(Action::OpenApp, true).is_err());
        assert!(navigation_choice(Action::Recheck, true).is_err());
        assert_eq!(navigation_choice(Action::Locate, true), Ok(false));
        assert_eq!(navigation_choice(Action::Proceed, true), Ok(true));
    }

    #[tokio::test]
    async fn a_stale_navigation_action_cannot_start_a_new_process() {
        let (tx, _rx) = mpsc::channel();
        let (cmd, actions) = mpsc::channel();
        cmd.send(Action::Proceed).unwrap();
        let result = acquire(
            &tx,
            &actions,
            &AtomicBool::new(false),
            false,
            |request| {
                assert_eq!(request, Request::Inspect);
                ready(Err("notRunning"))
            },
            || Ok(()),
        )
        .await;
        assert_eq!(result.err(), Some("changed"));
    }

    #[tokio::test]
    async fn recovery_only_rediscovers_and_never_relaunches_after_a_slow_login() {
        let (tx, rx) = mpsc::channel();
        let (cmd, actions) = mpsc::channel();
        let mut calls = Vec::new();
        for event in [Action::OpenApp, Action::Recheck, Action::Recheck] {
            cmd.send(event).unwrap()
        }
        let result = acquire(
            &tx,
            &actions,
            &AtomicBool::new(false),
            false,
            |op| {
                calls.push(op);
                ready(match calls.len() {
                    1 | 3 => Err("notRunning"),
                    2 => Err("login"),
                    _ => Ok(NativeTarget::fixture()),
                })
            },
            || Ok(()),
        )
        .await;
        assert!(result.is_ok());
        assert_eq!(
            calls,
            [
                Request::Inspect,
                Request::Launch,
                Request::Inspect,
                Request::Inspect
            ]
        );
        assert_eq!(
            rx.try_iter()
                .filter(|u| matches!(u,Update::Page(p) if p.mode==Mode::Recover))
                .count(),
            2
        );
    }

    #[tokio::test]
    async fn tray_login_missing_install_and_ambiguous_never_offer_launch() {
        for (discovery, install) in [
            ("notRunning", "tray"),
            ("notRunning", "installation"),
            ("ambiguous", ""),
            ("login", ""),
            ("tray", ""),
            ("runtimeMissing", ""),
        ] {
            let (tx, rx) = mpsc::channel();
            let (cmd, actions) = mpsc::channel();
            cmd.send(Action::Recheck).unwrap();
            let mut n = 0;
            let result = acquire(
                &tx,
                &actions,
                &AtomicBool::new(false),
                false,
                |op| {
                    assert_eq!(op, Request::Inspect);
                    n += 1;
                    ready(if n == 1 {
                        Err(discovery)
                    } else {
                        Ok(NativeTarget::fixture())
                    })
                },
                || {
                    assert!(!install.is_empty());
                    Err(install)
                },
            )
            .await;
            assert!(result.is_ok());
            assert!(
                matches!(rx.recv().unwrap(),Update::Page(p) if p.primary_action()==Action::Recheck && p.secondary.is_empty())
            );
        }
    }

    #[tokio::test]
    async fn never_retargets_a_direct_launch_or_replays_a_denied_or_cancelled_request() {
        for (reason, exact) in [
            ("notRunning", true),
            ("tray", true),
            ("denied", false),
            ("interrupted", false),
            ("navigationRefused", false),
        ] {
            let (tx, rx) = mpsc::channel();
            let (_cmd, actions) = mpsc::channel();
            let r = acquire(
                &tx,
                &actions,
                &AtomicBool::new(false),
                exact,
                |op| {
                    assert_eq!(op, Request::Inspect);
                    ready(Err(reason))
                },
                || panic!("must not resolve another installation"),
            )
            .await;
            assert_eq!(r.err(), Some(reason));
            assert!(rx.try_recv().is_err());
        }
        let (tx, _rx) = mpsc::channel();
        let (_cmd, actions) = mpsc::channel();
        let cancelled = acquire(
            &tx,
            &actions,
            &AtomicBool::new(true),
            false,
            |_| ready(Err("unexpected")),
            || Ok(()),
        )
        .await;
        assert_eq!(cancelled.err(), Some("interrupted"));
    }

    #[test]
    fn recovery_is_localized_and_does_not_imply_consent() {
        for (locale, launch, recheck) in [
            (Locale::Chinese, "打开企业微信", "重新检测"),
            (Locale::English, "Open WeCom", "Check again"),
            (Locale::Japanese, "WeCom を開く", "再検出"),
        ] {
            language::set(locale);
            assert_eq!(Page::launch().primary, launch);
            assert_eq!(Page::recover("login").primary, recheck);
            assert_ne!(
                Page::recover("tray").body,
                Page::recover("installation").body
            );
            assert_eq!(
                Page::binding(&NativeTarget::fixture()).primary_action(),
                Action::Proceed
            );
        }
        language::set(Locale::Chinese);
    }
}
