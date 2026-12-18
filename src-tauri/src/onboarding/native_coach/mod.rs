//! Native companion for the desktop session and the explicit quick entry.
//! Only the shared surface adapter handles other applications or delivers input.
use super::{
    coach,
    native_surface::{self, Placement, Rect},
    Attempt, SURFACE,
};
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Receiver, Sender},
        Arc,
    },
    time::Instant,
};

pub(crate) mod diagnostics;
mod driver;
mod language;
mod marker;
mod paint;
mod window;

#[derive(Clone, Copy, PartialEq, Debug)]
enum Mode {
    Waiting,
    Bind,
    Tracking,
    Missing,
    Matched,
    Stopped,
    Fixture,
    Navigating,
    Delivered,
    Sent,
    Unknown,
    Stale,
    Return,
}

#[derive(Clone)]
struct Page {
    step: Option<usize>,
    mode: Mode,
    title: String,
    body: String,
    primary: &'static str,
    secondary: &'static str,
}
#[derive(Clone, Copy, PartialEq)]
enum Action {
    Proceed,
    Locate,
    Refresh,
}
enum Update {
    Heartbeat(Placement),
    Page(Page),
    Bind(u64),
    Detached(Page),
    Done,
    Frame(Option<Placement>, Option<Rect>),
    Finished(&'static str),
}

pub fn run_if_requested() -> bool {
    let mut args = std::env::args_os().skip(1);
    let fixture = match args.next().as_deref().and_then(|s| s.to_str()) {
        Some("--show-coach") => false,
        Some("--native-coach-fixture") if cfg!(debug_assertions) => true,
        _ => return false,
    };
    let locale = args
        .next()
        .and_then(|s| s.into_string().ok())
        .unwrap_or_else(|| "zh-CN".into());
    // Interactive operator mode supports one explicit, reported binding. It
    // never consumes a prior launch, persisted approval or input event.
    let direct = if !fixture && locale == "--start-guide" {
        let values = args
            .by_ref()
            .take(3)
            .map(|a| a.to_string_lossy().into_owned())
            .collect::<Vec<_>>();
        if values.len() != 3 {
            std::process::exit(2)
        }
        Some(values.join(":"))
    } else {
        None
    };
    let lang = language::Locale::parse(&locale);
    language::set(lang);
    if args.next().is_some() {
        std::process::exit(2)
    }
    if !fixture {
        diagnostics::start()
    }
    let started = Instant::now();
    let cancel = Arc::new(AtomicBool::new(false));
    let (outgoing, incoming) = mpsc::channel();
    let (commands, actions) = mpsc::channel();
    // Create and paint the local shell before starting any discovery work.
    let result = window::run(
        fixture,
        started,
        commands,
        incoming,
        cancel.clone(),
        move |stop| {
            if fixture {
                return None;
            }
            Some(std::thread::spawn(move || {
                language::set(lang);
                let result = tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                    .map_err(|_| "cua")
                    .and_then(|rt| rt.block_on(guide(&outgoing, actions, &stop, direct)));
                let _ = outgoing.send(match result {
                    Ok(()) => Update::Done,
                    Err(code) => Update::Finished(code),
                });
            }))
        },
    );
    if result.is_err() {
        eprintln!("DCC Buddy could not create the native guide.");
        std::process::exit(1)
    }
    !super::resume_pending()
}

async fn guide(
    tx: &Sender<Update>,
    mut actions: Receiver<Action>,
    cancel: &AtomicBool,
    direct: Option<String>,
) -> Result<(), &'static str> {
    let target = match native_surface::discover(&SURFACE).await {
        Err("notRunning") if direct.is_none() => {
            tx.send(Update::Page(Page::launch()))
                .map_err(|_| "changed")?;
            if driver::choice(&actions, cancel).await? != Action::Proceed {
                return Err("interrupted");
            }
            native_surface::launch(&SURFACE).await?
        }
        other => other?,
    };
    let mut attempt = Attempt::new(Some(target.clone()))?;
    if cancel.load(Ordering::Acquire) {
        return Err("interrupted");
    }
    tx.send(Update::Page(Page::binding(&target)))
        .map_err(|_| "changed")?;
    let automatic = if let Some(expected) = direct {
        if !target.navigation || !super::direct_target(&target, &expected, &super::DIRECT_CONSUMED)
        {
            return Err("changed");
        }
        let (submit, answer) = mpsc::sync_channel(1);
        std::thread::spawn(move || {
            let mut line = String::new();
            if std::io::stdin().read_line(&mut line).is_ok()
                && line.trim() == format!("start {expected}")
            {
                let _ = submit.send(());
            }
        });
        println!("guide ready for explicit confirmation");
        let until = Instant::now() + std::time::Duration::from_secs(300);
        loop {
            if cancel.load(Ordering::Acquire) || Instant::now() >= until {
                return Err("interrupted");
            }
            if let Ok(action) = actions.try_recv() {
                break action == Action::Proceed;
            }
            if answer.try_recv().is_ok() {
                break true;
            }
            tokio::time::sleep(std::time::Duration::from_millis(40)).await;
        }
    } else {
        driver::choice(&actions, cancel).await? == Action::Proceed && target.navigation
    };
    tx.send(Update::Page(Page::step(0, Mode::Tracking)))
        .map_err(|_| "changed")?;
    let placement = native_surface::enter(&SURFACE, &target, true, cancel).await?;
    attempt.arrived()?;
    driver::Driver {
        target: &target,
        stop: cancel,
        events: tx,
        actions: &mut actions,
    }
    .drive(placement, automatic, |index| advance(&mut attempt, index))
    .await?;
    // The private checkpoint owns no provider, listener, geometry or token.
    drop(target);
    tx.send(Update::Detached(Page::handoff()))
        .map_err(|_| "changed")?;
    if driver::choice(&actions, cancel).await? != Action::Proceed {
        return Err("changed");
    }
    attempt.returned()?;
    diagnostics::record(diagnostics::Stage::AwaitingVerification);
    let mut pending = super::RESUME.lock().map_err(|_| "busy")?;
    *pending = Some(attempt);
    Ok(())
}

fn advance(a: &mut Attempt, index: usize) -> super::Result<()> {
    let b = a.runtime.binding();
    if Some(&b.step_id.as_str()) != ["workspace", "bot"].get(index) {
        return Err("changed");
    }
    a.confirm(&b)?;
    if index == 1 {
        diagnostics::record(diagnostics::Stage::WaitingHuman);
        a.sealed = true;
        a.placement = None;
        a.hint = None;
        a.visible_frame = None;
        a.mark = None;
        a.target = None;
    }
    Ok(())
}

pub(super) fn desktop<R: tauri::Runtime>(
    main: &tauri::WebviewWindow<R>,
    guide: &super::LiveGuide,
    binding: guidekit::runtime::Binding,
    target: native_surface::NativeTarget,
    initial: Placement,
    locale: &str,
    automatic: bool,
) -> super::Result<()> {
    use tauri::{Emitter, Manager};
    let lang = language::Locale::parse(locale);
    let (tx, rx) = mpsc::channel();
    let (commands, mut actions) = mpsc::channel();
    let stop = Arc::new(AtomicBool::new(false));
    let (finished, receipt) = tokio::sync::oneshot::channel();
    guide.with(&binding, |a| {
        a.armed = false;
        a.job = Some(super::CoachJob {
            cancel: stop.clone(),
            stopped: Some(receipt),
        });
        Ok(())
    })?;
    let main = main.clone();
    let session = binding.session_id.clone();
    std::thread::Builder::new()
        .name("dcc-buddy-coach".into())
        .spawn(move || {
            language::set(lang);
            let app = main.clone();
            let outcome = window::run(false, Instant::now(), commands, rx, stop, move |flag| {
                Some(std::thread::spawn(move || {
                    language::set(lang);
                    let mut expected = binding;
                    let mut driver = driver::Driver {
                        target: &target,
                        stop: &flag,
                        events: &tx,
                        actions: &mut actions,
                    };
                    let result = tokio::runtime::Builder::new_current_thread()
                        .enable_all()
                        .build()
                        .map_err(|_| "cua")
                        .and_then(|rt| {
                            rt.block_on(driver.drive(initial, automatic, |index| {
                                if flag.load(Ordering::Acquire) {
                                    return Err("interrupted");
                                }
                                expected =
                                    app.state::<super::LiveGuide>().with(&expected, |a| {
                                        advance(a, index)?;
                                        Ok(a.runtime.binding())
                                    })?;
                                Ok(())
                            }))
                        });
                    if let Err(code) = result {
                        diagnostics::record(diagnostics::Stage::failure(code));
                        let _ = app.emit_to(
                            "main",
                            "guide-surface-status",
                            serde_json::json!({"session_id":expected.session_id,"code":code}),
                        );
                    }
                    let terminal = match result {
                        Err(code) if !flag.load(Ordering::Acquire) && code != "interrupted" => {
                            Update::Finished(code)
                        }
                        _ => Update::Done,
                    };
                    let _ = finished.send(result);
                    let _ = tx.send(terminal);
                }))
            });
            if outcome.is_err() {
                let _ = main.emit_to(
                    "main",
                    "guide-surface-status",
                    serde_json::json!({"session_id":session,"code":"coach"}),
                );
            }
        })
        .map_err(|_| "coach")?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_direct_binding_offers_auto_only_when_the_pinned_capability_exists() {
        let mut target = native_surface::NativeTarget::fixture();
        let limited = Page::binding(&target);
        assert_eq!(limited.primary, "仅指引");
        assert!(limited.secondary.is_empty());
        target.navigation = true;
        let full = Page::binding(&target);
        assert_eq!(full.primary, "开始自动导航");
        assert_eq!(full.secondary, "仅指引");
        assert!(full.body.contains("PID=17"));
        assert!(full.body.contains("HWND=123"));
        assert!(Page::error("navigationRefused").secondary.is_empty());
    }

    #[test]
    fn missing_targets_offer_manual_steps_without_an_automatic_action() {
        for i in 0..2 {
            let page = Page::step(i, Mode::Missing);
            assert!(page.body.contains("未找到唯一入口"));
            assert_eq!(page.secondary, "重新定位");
        }
        assert!(Page::error("navigationRefused").secondary.is_empty());
        assert!(Page::step(0, Mode::Tracking).primary.is_empty());
        assert!(Page::launch().secondary.is_empty());
    }
}

#[cfg(test)]
mod handoff_tests {
    use super::*;

    #[test]
    fn native_handoff_preserves_the_session_and_never_verifies_the_connection() {
        let mut a = Attempt::new(Some(native_surface::NativeTarget::fixture())).unwrap();
        let id = a.runtime.binding().session_id;
        a.arrived().unwrap();
        assert!(advance(&mut a, 1).is_err());
        advance(&mut a, 0).unwrap();
        assert_eq!(a.runtime.binding().step_id, "bot");
        assert!(a.returned().is_err());
        advance(&mut a, 1).unwrap();
        assert!(a.target.is_none() && a.sealed && a.placement.is_none());
        assert_eq!(a.runtime.binding().step_id, "configure");
        a.returned().unwrap();
        assert_eq!(a.runtime.binding().session_id, id);
        assert_eq!(a.runtime.binding().step_id, "subscribe");
        assert_eq!(a.runtime.state()["status"], "active");
        assert!(a.step(super::super::Input::Success {}).is_err());
    }

    #[test]
    fn a_stale_arrow_always_changes_the_instruction() {
        let page = Page::step(1, Mode::Matched);
        assert_eq!(page.without_anchor().mode, Mode::Stale);
        assert!(!page.without_anchor().body.contains("箭头指向"));
        assert_eq!(Page::step(1, Mode::Unknown).secondary, "");
    }
}
