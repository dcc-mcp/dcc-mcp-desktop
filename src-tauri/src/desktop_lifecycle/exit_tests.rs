//! Deterministic shutdown races. Only Tauri's in-memory mock and synthetic work.
use super::*;
use std::sync::{mpsc, Barrier};
use std::thread;

const TIMEOUT: Duration = Duration::from_secs(4);

#[test]
fn a_quick_launch_waits_out_the_old_owner_instead_of_accepting_a_hidden_wakeup() {
    let mut attempts = 0;
    let result = after_previous_exit(std::time::Instant::now() + TIMEOUT, || {
        attempts += 1;
        (attempts == 2)
            .then(|| SingleInstanceBootstrap::Primary(Arc::new(DesktopLifecycleState::new(None))))
    });
    assert!(matches!(result, SingleInstanceBootstrap::Primary(_)));
    assert_eq!(attempts, 2);
    assert!(matches!(
        after_previous_exit(std::time::Instant::now(), || None),
        SingleInstanceBootstrap::PeerWakeupFailed(_)
    ));
}

#[test]
fn a_finished_synchronous_update_does_not_swallow_a_later_explicit_quit() {
    let gate = ExitGate::default();
    gate.mark_stopping();
    gate.prepare(|| {});
    gate.drain(|| {}, || {});
    assert!(!gate.is_draining());
    assert!(gate.claim_quit());
    assert!(!gate.claim_quit());
    gate.drain(|| panic!("already stopped"), || panic!("already released"));
}

#[test]
fn concurrent_quit_and_eviction_claim_one_worker() {
    let gate = Arc::new(ExitGate::default());
    let barrier = Arc::new(Barrier::new(8));
    let workers: Vec<_> = (0..8)
        .map(|_| {
            let gate = Arc::clone(&gate);
            let barrier = Arc::clone(&barrier);
            thread::spawn(move || {
                barrier.wait();
                gate.claim_quit()
            })
        })
        .collect();
    assert_eq!(
        workers
            .into_iter()
            .map(|worker| worker.join().unwrap())
            .filter(|won| *won)
            .count(),
        1
    );
    assert!(gate.is_exiting());
    assert!(gate.is_draining());
}

#[test]
fn slow_teardown_returns_to_the_caller_and_keeps_the_lease_until_the_last_stop() {
    let gate = Arc::new(ExitGate::default());
    let caller = thread::current().id();
    let (send, events) = mpsc::channel();
    let (resume, blocked) = mpsc::channel();
    assert!(gate.claim_quit());
    let worker = Arc::clone(&gate);
    let background = send.clone();
    hide_then_drain(
        || send.send(("hide", thread::current().id())).unwrap(),
        || gate.prepare(|| send.send(("webview", thread::current().id())).unwrap()),
        move || {
            worker.drain(
                || {
                    background.send(("stop", thread::current().id())).unwrap();
                    blocked.recv_timeout(TIMEOUT).unwrap();
                    background
                        .send(("last-stop", thread::current().id()))
                        .unwrap();
                },
                || background.send(("unlock", thread::current().id())).unwrap(),
            );
            background.send(("exit", thread::current().id())).unwrap();
        },
    );
    assert_eq!(events.recv_timeout(TIMEOUT).unwrap(), ("hide", caller));
    assert_eq!(events.recv_timeout(TIMEOUT).unwrap(), ("webview", caller));
    let (name, thread_id) = events.recv_timeout(TIMEOUT).unwrap();
    assert_eq!(name, "stop");
    assert_ne!(thread_id, caller);
    assert!(gate.is_draining());
    assert!(!gate.claim_quit());
    assert!(events.try_recv().is_err());
    resume.send(()).unwrap();
    for name in ["last-stop", "unlock", "exit"] {
        assert_eq!(events.recv_timeout(TIMEOUT).unwrap(), (name, thread_id));
    }
    assert!(!gate.is_draining());
    assert!(gate.is_exiting());
    assert!(!gate.claim_quit());
}

#[test]
fn synchronous_installer_waits_for_an_inflight_drain_without_unlocking_early() {
    let gate = Arc::new(ExitGate::default());
    let (ready, entered) = mpsc::channel();
    let (resume, blocked) = mpsc::channel();
    let (done, observed) = mpsc::channel();
    let unlocked = Arc::new(AtomicBool::new(false));
    let first = {
        let gate = gate.clone();
        let unlocked = unlocked.clone();
        thread::spawn(move || {
            assert!(gate.claim_quit());
            gate.prepare(|| {});
            gate.drain(
                || {
                    ready.send(()).unwrap();
                    blocked.recv_timeout(TIMEOUT).unwrap();
                },
                || assert!(!unlocked.swap(true, Ordering::AcqRel)),
            );
        })
    };
    entered.recv_timeout(TIMEOUT).unwrap();
    let (called, waiting) = mpsc::channel();
    let installer = {
        let gate = gate.clone();
        let unlocked = unlocked.clone();
        thread::spawn(move || {
            gate.prepare(|| panic!("the WebView must only close once"));
            called.send(()).unwrap();
            gate.drain(|| panic!("duplicate drain"), || panic!("early release"));
            done.send(unlocked.load(Ordering::Acquire)).unwrap();
        })
    };
    waiting.recv_timeout(TIMEOUT).unwrap();
    assert!(matches!(
        observed.recv_timeout(Duration::from_millis(40)),
        Err(mpsc::RecvTimeoutError::Timeout)
    ));
    assert!(!unlocked.load(Ordering::Acquire));
    resume.send(()).unwrap();
    assert!(observed.recv_timeout(TIMEOUT).unwrap());
    first.join().unwrap();
    installer.join().unwrap();
    gate.drain(|| panic!("duplicate exit"), || panic!("duplicate unlock"));
}

#[test]
fn tray_hide_is_reversible_but_confirmed_quit_hides_all_owned_windows_and_refuses_wakeup() {
    let app = tauri::test::mock_app();
    let state = Arc::new(DesktopLifecycleState::new(None));
    app.manage(state.clone());
    for label in ["main", "tray", "pet", "auxiliary"] {
        tauri::WindowBuilder::new(&app, label).build().unwrap();
    }
    let main = app.get_window("main").unwrap();
    crate::hide_main_window(main.clone()).unwrap();
    assert!(!is_exiting(app.handle()));
    assert!(state.activate_existing_window(app.handle()));
    assert!(main.is_visible().unwrap());
    assert!(state.exit.claim_quit());
    // MockRuntime does not update is_visible() after hide(). Record the actual
    // calls, including the main-first ordering, and assert the lifecycle state.
    let mut hidden = Vec::new();
    hide_owned_windows(app.handle(), |window| {
        window.hide().unwrap();
        hidden.push(window.label().to_owned());
        true
    });
    assert_eq!(hidden[0], "main");
    hidden.sort();
    assert_eq!(hidden, ["auxiliary", "main", "pet", "tray"]);
    assert!(is_draining(app.handle()));
    assert!(!state.activate_existing_window(app.handle()));
    crate::tray::show_main_window(app.handle());
    state.mark_window_visible(app.handle(), true);
    assert!(!state.startup_snapshot().window_visible);
    assert_eq!(app.windows().len(), 4);
}

#[test]
fn a_failed_hide_never_skips_the_other_owned_surfaces_or_touches_another_app() {
    let app = tauri::test::mock_app();
    let unrelated = tauri::test::mock_app();
    for label in ["main", "pet"] {
        tauri::WindowBuilder::new(&app, label).build().unwrap();
    }
    tauri::WindowBuilder::new(&unrelated, "unrelated")
        .build()
        .unwrap();
    let mut calls = Vec::new();
    hide_owned_windows(app.handle(), |window| {
        calls.push(window.label().to_owned());
        window.label() != "main"
    });
    assert_eq!(calls, ["main", "pet"]);
    assert!(unrelated.get_window("unrelated").is_some());
}
