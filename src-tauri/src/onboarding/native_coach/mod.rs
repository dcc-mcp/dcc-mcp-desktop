//! Native companion for the desktop session and the explicit quick entry.
//! Only the shared surface adapter handles other applications or delivers input.
use super::{
    coach,
    native_surface::{self, Placement, Rect, StartAt},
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

mod consent;
mod deadline;
pub(crate) mod diagnostics;
mod driver;
#[cfg(debug_assertions)]
mod fixture_flow;
mod language;
mod marker;
mod paint;
mod presentation;
mod selector;
mod startup;
mod window;

#[derive(Clone, Copy, PartialEq, Debug)]
enum Mode {
    Waiting,
    OfferLaunch,
    Recover,
    Bind,
    CanResume,
    ResumeChoice,
    AutoStart,
    Unconfirmed,
    CheckWorkbench,
    InputActive,
    AreaMissing,
    AutoMissing,
    AutoAmbiguous,
    AreaAmbiguous,
    AreaExpired,
    AreaCancelled,
    AreaChoosing,
    AreaMatched,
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
#[derive(Clone, Copy, PartialEq, Debug)]
enum Action {
    Area,
    Resume,
    OpenApp,
    Recheck,
    Proceed,
    Locate,
    Refresh,
}
enum Update {
    Arm(Page, tokio::sync::oneshot::Sender<bool>),
    Present(presentation::Request),
    Select(selector::Prompt),
    Heartbeat(Placement),
    Page(Page),
    Bind(u64),
    Detached(Page),
    Done,
    Frame(Option<Placement>, Option<Rect>),
    Finished(&'static str),
}

struct Direct {
    expected: String,
    start: StartAt,
    automatic: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum RailRequest {
    Off,
    WorkbenchOnly,
    PanelOnly,
    FullGuide,
}
impl RailRequest {
    fn parse(arg: &str) -> Self {
        match arg {
            "--start-rail" | "--open-workbench" => Self::WorkbenchOnly,
            "--start-panel" | "--open-active-bot" => Self::PanelOnly,
            "--guide-wecom-with-rail" => Self::FullGuide,
            _ => Self::Off,
        }
    }
}

fn shortcut(arg: &str) -> Option<StartAt> {
    match arg {
        "--guide-wecom" | "--open-workbench" | "--guide-wecom-with-rail" => {
            Some(StartAt::Workspace)
        }
        "--open-smart-bot" | "--open-active-bot" => Some(StartAt::Bot),
        _ => None,
    }
}

pub fn run_if_requested() -> bool {
    let mut args = std::env::args_os().skip(1);
    let fixture = match args.next().as_deref().and_then(|s| s.to_str()) {
        Some("--show-coach") => false,
        Some("--native-coach-fixture" | "--native-coach-flow") if cfg!(debug_assertions) => true,
        _ => return false,
    };
    let locale = args
        .next()
        .and_then(|s| s.into_string().ok())
        .unwrap_or_else(|| "zh-CN".into());
    // Interactive operator mode supports one explicit, reported binding. It
    // never consumes a prior launch, persisted approval or input event.
    let direct = if !fixture
        && matches!(
            locale.as_str(),
            "--start-guide" | "--start-rail" | "--start-bot" | "--start-panel" | "--hint-bot"
        ) {
        let values = args
            .by_ref()
            .take(3)
            .map(|a| a.to_string_lossy().into_owned())
            .collect::<Vec<_>>();
        if values.len() != 3 {
            std::process::exit(2)
        }
        Some(Direct {
            expected: values.join(":"),
            start: if matches!(locale.as_str(), "--start-guide" | "--start-rail") {
                StartAt::Workspace
            } else {
                StartAt::Bot
            },
            automatic: locale != "--hint-bot",
        })
    } else {
        None
    };
    let auto_start = if fixture { None } else { shortcut(&locale) };
    let rail = if fixture {
        RailRequest::Off
    } else {
        RailRequest::parse(&locale)
    };
    let resume_only = !fixture && locale == "--workbench";
    let lang = if resume_only || auto_start.is_some() {
        let raw = args
            .next()
            .and_then(|s| s.into_string().ok())
            .unwrap_or_default();
        language::Locale::parse(&raw)
    } else {
        language::Locale::parse(&locale)
    };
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
                    .and_then(|rt| {
                        rt.block_on(guide(
                            &outgoing,
                            actions,
                            &stop,
                            direct,
                            resume_only,
                            auto_start,
                            rail,
                        ))
                    });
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
    direct: Option<Direct>,
    resume_only: bool,
    auto_start: Option<StartAt>,
    rail: RailRequest,
) -> Result<(), &'static str> {
    let exact = direct.is_some() || resume_only || auto_start.is_some();
    let target = startup::resolve(tx, &actions, cancel, exact).await?;
    let panel = matches!(rail, RailRequest::PanelOnly | RailRequest::FullGuide);
    if panel && !target.workbench_panel {
        return Err("profileMismatch");
    }
    if rail != RailRequest::Off && (!exact || !target.workbench_rail || !target.workbench_auto) {
        return Err("profileMismatch");
    }
    // The dedicated selection shortcut cannot silently downgrade to an
    // older provider. The ordinary guide retains its explicit read-only path.
    if resume_only && !(target.navigation_bot && (target.workbench_region || target.workbench_auto))
    {
        return Err("runtimeMissing");
    }
    let mut attempt = Attempt::new(Some(target.clone()))?;
    if cancel.load(Ordering::Acquire) {
        return Err("interrupted");
    }
    let (start, automatic) = if let Some(start) = auto_start {
        start.validate(&target, true)?;
        if !target.workbench_auto
            || !target.navigation_bot
            || (start == StartAt::Workspace && !target.workbench_probe)
        {
            return Err("profileMismatch");
        }
        attempt.auto_guard = Some(native_surface::automatic::reserve()?);
        // This switch is only used by the dedicated user-launched shortcut.
        // Render the exact binding before asking for any navigation authority.
        let mut page = Page::auto_binding(&target, start);
        if matches!(rail, RailRequest::WorkbenchOnly | RailRequest::FullGuide) {
            page.title = language::rail_title(rail == RailRequest::WorkbenchOnly).into();
        }
        presentation::arm(tx, page, cancel).await?;
        (start, true)
    } else if let Some(direct) = direct {
        direct.start.validate(&target, direct.automatic)?;
        if direct.start == StartAt::Bot && direct.automatic && !target.workbench_auto {
            return Err("profileMismatch");
        }
        if !super::direct_target(&target, &direct.expected, &super::DIRECT_CONSUMED) {
            return Err("changed");
        }
        let mut page = if direct.start == StartAt::Bot {
            Page::bot_binding(&target, direct.automatic)
        } else {
            Page::binding(&target)
        };
        // A bound operator command must never change scope in response to a
        // stale launch or a second, unrelated command.
        if page.mode == Mode::CanResume {
            page.mode = Mode::Bind;
        }
        if rail == RailRequest::WorkbenchOnly {
            page.title = language::rail_title(true).into();
            page.secondary = "";
        }
        if rail == RailRequest::PanelOnly {
            page.secondary = "";
        }
        tx.send(Update::Page(page)).map_err(|_| "changed")?;
        let (submit, answer) = mpsc::sync_channel(1);
        let verb = match (direct.start, direct.automatic) {
            (StartAt::Bot, true) if rail == RailRequest::PanelOnly => "start-panel",
            (StartAt::Workspace, true) if rail == RailRequest::WorkbenchOnly => "start-rail",
            (StartAt::Workspace, _) => "start",
            (StartAt::Bot, false) => "hint-bot",
            (StartAt::Bot, true) => "start-bot",
        };
        let expected = format!("{verb} {}", direct.expected);
        std::thread::spawn(move || {
            let mut line = String::new();
            if std::io::stdin().read_line(&mut line).is_ok() && line.trim() == expected {
                let _ = submit.send(());
            }
        });
        println!("guide ready for explicit confirmation");
        let until = Instant::now() + std::time::Duration::from_secs(300);
        let auto = loop {
            if cancel.load(Ordering::Acquire) || Instant::now() >= until {
                return Err("interrupted");
            }
            if let Ok(action) = actions.try_recv() {
                break startup::navigation_choice(action, direct.automatic)?;
            }
            if answer.try_recv().is_ok() {
                break direct.automatic;
            }
            tokio::time::sleep(std::time::Duration::from_millis(40)).await;
        };
        (direct.start, auto)
    } else {
        let action = if resume_only {
            Action::Resume
        } else {
            tx.send(Update::Page(Page::binding(&target)))
                .map_err(|_| "changed")?;
            driver::choice(&actions, cancel).await?
        };
        if action == Action::Resume {
            StartAt::Bot.validate(&target, false)?;
            tx.send(Update::Page(Page::bot_binding(
                &target,
                target.navigation_bot && target.workbench_auto,
            )))
            .map_err(|_| "changed")?;
            (
                StartAt::Bot,
                startup::navigation_choice(
                    driver::choice(&actions, cancel).await?,
                    target.navigation_bot && target.workbench_auto,
                )?,
            )
        } else {
            (
                StartAt::Workspace,
                startup::navigation_choice(action, target.navigation)?,
            )
        }
    };
    start.validate(&target, automatic)?;
    if rail != RailRequest::Off
        && (!automatic || (rail == RailRequest::PanelOnly) != (start == StartAt::Bot))
    {
        return Err("profileMismatch");
    }
    if automatic && (start == StartAt::Bot || target.workbench_auto) && attempt.auto_guard.is_none()
    {
        attempt.auto_guard = Some(native_surface::automatic::reserve()?);
    }
    tx.send(Update::Page(Page::step(start.index(), Mode::Tracking)))
        .map_err(|_| "changed")?;
    diagnostics::record(diagnostics::Stage::EnterRequested);
    let placement = native_surface::enter(&SURFACE, &target, true, cancel).await?;
    diagnostics::record(diagnostics::Stage::EnterConfirmed);
    attempt.arrived()?;
    let end = deadline::for_attempt(&attempt)?;
    deadline::run(end, cancel, async {
        let (placement, start) =
            if matches!(rail, RailRequest::WorkbenchOnly | RailRequest::FullGuide) {
                let original = driver::open_workbench(&target, placement, cancel, tx).await?;
                if rail == RailRequest::WorkbenchOnly {
                    // This entry owns no app-area grant. A delivery acknowledgement
                    // is not a fact about the loaded page or about account setup.
                    return Ok(());
                }
                tokio::time::sleep(std::time::Duration::from_millis(650)).await;
                if cancel.load(Ordering::Acquire) {
                    return Err("interrupted");
                }
                let fresh = native_surface::authoritative(&SURFACE, &target, original).await?;
                if fresh != original {
                    return Err("changed");
                }
                (fresh, StartAt::Bot)
            } else {
                (placement, start)
            };
        driver::Driver {
            target: &target,
            panel,
            stop: cancel,
            events: tx,
            actions: &mut actions,
        }
        .drive(placement, start, automatic, |index| {
            advance(&mut attempt, index)
        })
        .await?;
        // The private checkpoint owns no provider, listener, geometry or token.
        drop(target);
        tx.send(Update::Detached(Page::handoff()))
            .map_err(|_| "changed")?;
        if driver::choice(&actions, cancel).await? != Action::Proceed {
            return Err("changed");
        }
        Ok(())
    })
    .await?;
    if rail == RailRequest::WorkbenchOnly {
        return Ok(());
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
    start: StartAt,
) -> super::Result<()> {
    use tauri::{Emitter, Manager};
    let lang = language::Locale::parse(locale);
    let (tx, rx) = mpsc::channel();
    let (commands, mut actions) = mpsc::channel();
    let stop = Arc::new(AtomicBool::new(false));
    let (finished, receipt) = tokio::sync::oneshot::channel();
    let end = guide.with(&binding, |a| {
        let end = deadline::for_attempt(a)?;
        a.armed = false;
        a.job = Some(super::CoachJob {
            cancel: stop.clone(),
            stopped: Some(receipt),
        });
        Ok(end)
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
                        panel: false,
                        stop: &flag,
                        events: &tx,
                        actions: &mut actions,
                    };
                    let result = tokio::runtime::Builder::new_current_thread()
                        .enable_all()
                        .build()
                        .map_err(|_| "cua")
                        .and_then(|rt| {
                            rt.block_on(deadline::run(
                                end,
                                &flag,
                                driver.drive(initial, start, automatic, |index| {
                                    if flag.load(Ordering::Acquire) {
                                        return Err("interrupted");
                                    }
                                    expected =
                                        app.state::<super::LiveGuide>().with(&expected, |a| {
                                            advance(a, index)?;
                                            Ok(a.runtime.binding())
                                        })?;
                                    Ok(())
                                }),
                            ))
                        });
                    if result.is_ok() && start == StartAt::Bot {
                        // Only after the provider is released and the human has
                        // explicitly confirmed the second step.
                        let _ = app.emit_to(
                            "main",
                            "guide-surface-status",
                            serde_json::json!({
                                "session_id":expected.session_id,"code":"handoffReady"
                            }),
                        );
                    }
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
    fn the_rail_is_an_explicit_first_step_with_a_separate_one_entry_route() {
        for arg in [
            "--start-guide",
            "--guide-wecom",
            "--open-smart-bot",
            "--workbench",
            "zh-CN",
            "--native-coach-flow",
        ] {
            assert_eq!(RailRequest::parse(arg), RailRequest::Off);
        }
        assert_eq!(
            RailRequest::parse("--start-rail"),
            RailRequest::WorkbenchOnly
        );
        assert_eq!(shortcut("--start-rail"), None);
        assert_eq!(
            RailRequest::parse("--open-workbench"),
            RailRequest::WorkbenchOnly
        );
        assert_eq!(shortcut("--open-workbench"), Some(StartAt::Workspace));
        assert_eq!(shortcut("--open-active-bot"), Some(StartAt::Bot));
        assert_eq!(
            RailRequest::parse("--open-active-bot"),
            RailRequest::PanelOnly
        );
        assert_eq!(RailRequest::parse("--start-panel"), RailRequest::PanelOnly);
        assert_eq!(
            RailRequest::parse("--guide-wecom-with-rail"),
            RailRequest::FullGuide
        );
        assert_eq!(
            shortcut("--guide-wecom-with-rail"),
            Some(StartAt::Workspace)
        );
    }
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
    fn fresh_shortcut_begins_at_workbench_and_never_inherits_the_continuation() {
        assert_eq!(shortcut("--guide-wecom"), Some(StartAt::Workspace));
        assert_eq!(shortcut("--open-smart-bot"), Some(StartAt::Bot));
        for ordinary in [
            "--workbench",
            "--start-guide",
            "zh-CN",
            "--guide-wecom-extra",
        ] {
            assert_eq!(shortcut(ordinary), None);
        }
        let target = native_surface::NativeTarget::fixture();
        let page = Page::auto_binding(&target, StartAt::Workspace);
        assert!(page.title.contains("工作台"));
        assert_eq!(page.mode, Mode::AutoStart);
        assert_eq!(page.primary, "取消");
        assert!(page.secondary.is_empty());
        assert!(page.body.contains("PID=17") && page.body.contains("HWND=123"));
    }

    #[test]
    fn active_input_only_offers_a_fresh_check_in_all_three_locales() {
        for (locale, label, instruction) in [
            ("zh-CN", "已在工作台", "退出输入"),
            ("en-US", "App list visible", "Leave the text field"),
            ("ja-JP", "一覧を表示済み", "入力を終了"),
        ] {
            language::set(language::Locale::parse(locale));
            let pending = Page::step(0, Mode::InputActive);
            assert_eq!(pending.step, Some(0));
            assert!(pending.body.contains(instruction));
            assert_eq!(pending.primary, label);
            assert!(pending.secondary.is_empty());
            assert!(!marker::Marker::available(&pending));
            let stopped = Page::error("autoInputActive");
            assert_eq!(stopped.mode, Mode::Stopped);
            assert!(stopped.secondary.is_empty());
        }
        language::set(language::Locale::Chinese);
    }

    #[test]
    fn an_unverified_first_step_offers_only_a_recheck_not_a_manual_rectangle() {
        let pending = Page::step(0, Mode::CheckWorkbench);
        assert_eq!(pending.primary, "已在工作台");
        assert!(pending.secondary.is_empty());
        assert!(!marker::Marker::available(&pending));
        for mode in [Mode::AutoMissing, Mode::AutoAmbiguous] {
            let retry = Page::step(1, mode);
            assert!(retry.primary.is_empty());
            assert_eq!(retry.secondary, "重新识别");
            assert!(!marker::Marker::available(&retry));
        }
    }

    #[test]
    fn requesting_continuation_is_not_evidence_of_workbench_or_bot_completion() {
        let mut target = native_surface::NativeTarget::fixture();
        target.navigation = true;
        target.navigation_hints = true;
        assert_eq!(Page::binding(&target).mode, Mode::CanResume);
        assert_eq!(Page::bot_binding(&target, false).primary, "仅定位");
        assert_eq!(Page::bot_binding(&target, true).primary, "自动打开机器人");
        assert_eq!(Page::bot_binding(&target, true).secondary, "仅定位");
        let waiting = Page::auto_binding(&target, StartAt::Bot);
        assert_eq!(waiting.mode, Mode::AutoStart);
        assert_eq!(waiting.primary, "取消");
        assert!(waiting.secondary.is_empty());
        assert!(waiting.body.contains("PID=17") && waiting.body.contains("HWND=123"));
        assert!(Page::bot_binding(&target, false).secondary.is_empty());
        let mut attempt = Attempt::new(Some(target)).unwrap();
        attempt.arrived().unwrap();
        let pending = Page::step(1, Mode::Unconfirmed);
        assert!(pending.primary.is_empty());
        assert!(!marker::Marker::available(&pending));
        assert_eq!(attempt.runtime.binding().step_id, "workspace");
        assert!(advance(&mut attempt, 1).is_err());
        assert!(attempt.returned().is_err());
    }

    #[test]
    fn an_unverified_workbench_host_is_not_a_missing_bot_or_a_grant_refusal() {
        for lang in [
            language::Locale::Chinese,
            language::Locale::English,
            language::Locale::Japanese,
        ] {
            language::set(lang);
            let hidden = Page::error("autoHostHidden");
            assert_ne!(hidden.body, Page::error("autoMissing").body);
            assert_ne!(hidden.body, Page::error("navigationRefused").body);
            assert_eq!(hidden.mode, Mode::Stopped);
            assert_eq!(hidden.secondary, "");
        }
        language::set(language::Locale::Chinese);
    }

    #[test]
    fn selection_results_do_not_imply_permission_or_completion() {
        for locale in [
            language::Locale::Chinese,
            language::Locale::English,
            language::Locale::Japanese,
        ] {
            language::set(locale);
            let missing = Page::step(1, Mode::AreaMissing);
            let multiple = Page::step(1, Mode::AreaAmbiguous);
            assert_ne!(missing.body, multiple.body);
            for mode in [
                Mode::AreaMissing,
                Mode::AreaAmbiguous,
                Mode::AreaExpired,
                Mode::AreaCancelled,
            ] {
                let page = Page::step(1, mode);
                assert_eq!(page.primary_action(), Action::Area);
                assert!(!marker::Marker::available(&page));
            }
            let unavailable = Page::error("ocrUnavailable");
            let refused = Page::error("regionRefused");
            assert_ne!(unavailable.body, refused.body);
            assert!(unavailable.secondary.is_empty() && refused.secondary.is_empty());
            assert_eq!(
                Page::step(1, Mode::AreaMatched).without_anchor().mode,
                Mode::Stale
            );
        }
        language::set(language::Locale::Chinese);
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
