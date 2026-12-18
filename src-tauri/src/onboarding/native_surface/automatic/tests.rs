use super::*;
use std::sync::{Arc, Mutex};

struct Wire {
    observed: Value,
    consent: Option<Result<Value>>,
    acknowledged: Value,
    dispatch: Result<Value>,
    calls: Vec<Value>,
    events: Arc<Mutex<Vec<&'static str>>>,
}
impl Default for Wire {
    fn default() -> Self {
        Self {
            observed: json!({"ok":true,"status":"unique","click_allowed":true,"ttl_ms":8000,
                "context":"workbench_apps","source":"local_ocr","automatic_retry":false,
                "coordinate_space":"physical_desktop_pixels","target_ref":"target",
                "bounds":{"x":-1030,"y":130,"width":122,"height":40}}),
            consent: None,
            acknowledged: json!({"ok":true,"status":"presented","presentation_ref":"cue"}),
            dispatch: Ok(json!({"ok":true,"status":"dispatched"})),
            calls: vec![],
            events: Default::default(),
        }
    }
}

impl NavigationWire for Wire {
    async fn request(&mut self, args: Value) -> Result<Value> {
        assert_eq!(args["task_id"], "fresh");
        self.calls.push(args.clone());
        match args["method"].as_str().unwrap() {
            "workbench_auto_observe" => {
                assert_eq!(args["params"], json!({}));
                self.events.lock().unwrap().push("observe");
                Ok(self.observed.clone())
            }
            "workbench_auto_confirm" => {
                assert_eq!(
                    args["params"],
                    json!({"proposal_ref":"one-proposal","cue_hwnd":89})
                );
                self.events.lock().unwrap().push("confirm");
                tokio::time::sleep(Duration::from_millis(8)).await;
                self.consent.take().expect("not a consent scope")
            }
            "workbench_auto_presented" => {
                assert_eq!(args["params"], json!({"target_ref":"target","cue_hwnd":88}));
                // Exercise a real asynchronous proof delay without blocking the
                // concurrent state interval or acquiring a second grant.
                tokio::time::sleep(Duration::from_millis(220)).await;
                self.events.lock().unwrap().push("presented");
                Ok(self.acknowledged.clone())
            }
            "workbench_auto_open" => {
                assert_eq!(
                    args["params"],
                    json!({"target_ref":"target","presentation_ref":"cue"})
                );
                self.events.lock().unwrap().push("open");
                self.dispatch.clone()
            }
            _ => panic!("unexpected navigation method"),
        }
    }
}
fn frame() -> Placement {
    Placement {
        x: -1290,
        y: -120,
        width: 1200,
        height: 960,
        scale: 1.5,
        generation: Some([5; 32]),
    }
}

#[test]
fn automation_needs_a_new_capability_and_one_dedicated_scope() {
    let mut t = NativeTarget::fixture();
    t.navigation_bot = true;
    t.guide_target = true;
    let profile = DccCuaSurfaceAdapter {
        executable: "example.exe",
        install_relative: "example/example.exe",
        class: "Primary",
        label: "Example",
        navigation_profile: Some("wecom_workbench_robot"),
        targets: &[],
    };
    assert!(scope(
        &profile,
        &t,
        Destination::Apps {
            confirmation: t.workbench_auto_consent
        }
    )
    .is_err());
    t.workbench_auto = true;
    assert!(scope(&profile, &t, Destination::Rail).is_err());
    t.workbench_rail = true;
    assert!(scope(&profile, &t, Destination::Panel).is_err());
    t.workbench_panel = true;
    let panel = scope(&profile, &t, Destination::Panel).unwrap();
    assert_eq!(panel["navigation_profile"], "wecom_workbench_panel");
    assert_eq!(
        panel["allowed_actions"][0]["action"],
        "workbench_panel_open"
    );
    assert_eq!(panel["allowed_methods"].as_array().unwrap().len(), 3);
    let rail = scope(&profile, &t, Destination::Rail).unwrap();
    assert_eq!(rail["navigation_profile"], "wecom_workbench_rail");
    assert_eq!(rail["allowed_actions"][0]["action"], "workbench_rail_open");
    assert_eq!(
        rail["allowed_methods"],
        json!([
            "workbench_auto_observe",
            "workbench_auto_presented",
            "workbench_auto_open"
        ])
    );
    let args = scope(
        &profile,
        &t,
        Destination::Apps {
            confirmation: t.workbench_auto_consent,
        },
    )
    .unwrap();
    assert_eq!(args["navigation_profile"], "wecom_workbench_robot_auto");
    t.workbench_auto_consent = true;
    let extended = scope(
        &profile,
        &t,
        Destination::Apps {
            confirmation: t.workbench_auto_consent,
        },
    )
    .unwrap();
    assert_eq!(
        extended["allowed_methods"],
        json!([
            "workbench_auto_observe",
            "workbench_auto_confirm",
            "workbench_auto_presented",
            "workbench_auto_open"
        ])
    );
    assert_eq!(extended["allowed_actions"], args["allowed_actions"]);
    assert_eq!(
        args["allowed_methods"],
        json!([
            "workbench_auto_observe",
            "workbench_auto_presented",
            "workbench_auto_open"
        ])
    );
    assert_eq!(
        args["allowed_actions"],
        json!([{"action":"workbench_auto_open","input_kind":"navigation","authorization_category":"navigation","secret_input":false}])
    );
}

#[tokio::test]
async fn a_highlighted_rail_never_dispatches_or_counts_as_a_robot_match() {
    let mut wire = Wire::default();
    wire.observed = json!({"ok":true,"status":"hint_only","click_allowed":false,
        "context":"workbench_rail","highlighted":true,"automatic_retry":false,
        "coordinate_space":"physical_desktop_pixels","bounds":{"x":-1220,"y":130,"width":54,"height":20}});
    for dest in [Destination::Rail, Destination::Panel] {
        let result = sequence(
            &mut wire,
            "fresh",
            frame(),
            &AtomicBool::new(false),
            dest,
            |cue| {
                assert!(matches!(cue, Cue::Clear));
                std::future::ready(Ok(88))
            },
        )
        .await;
        if dest == Destination::Rail {
            assert!(matches!(result, Ok(Outcome::Hint(_))))
        } else {
            assert_eq!(result, Err("protocol"))
        }
        assert_eq!(wire.calls.len(), 1);
        wire.calls.clear();
    }
}

#[tokio::test]
async fn the_panel_rejects_app_and_sidebar_receipts_and_only_paints_a_bot_cue() {
    for context in ["workbench_rail", "workbench_apps", "workbench_panel"] {
        let mut wire = Wire::default();
        wire.observed["context"] = json!(context);
        let result = sequence(
            &mut wire,
            "fresh",
            frame(),
            &AtomicBool::new(false),
            Destination::Panel,
            |cue| async move {
                match cue {
                    Cue::Clear | Cue::Point(_) | Cue::Withdraw(88) => {}
                    Cue::Hold(88) => tokio::time::sleep(MIN_VISIBLE).await,
                    _ => panic!("unexpected secondary scope"),
                }
                Ok(88)
            },
        )
        .await;
        if context == "workbench_panel" {
            assert_eq!(result, Ok(Outcome::Dispatched));
            assert_eq!(wire.calls.len(), 3);
        } else {
            assert_eq!(result, Err("protocol"));
            assert_eq!(wire.calls.len(), 1);
        }
    }
}

#[tokio::test]
async fn rail_only_accepts_its_own_caption_and_presenter_receipt() {
    for case in ["app", "wrong_area", "semantic", "offer", "rail"] {
        let mut wire = Wire::default();
        if case != "app" {
            wire.observed["context"] = json!("workbench_rail");
        }
        if case != "wrong_area" {
            wire.observed["bounds"] = json!({"x":-1220,"y":130,"width":54,"height":20});
        }
        if case == "semantic" {
            wire.observed["source"] = json!("semantic");
        }
        if case == "offer" {
            wire.observed["status"] = json!("confirmation_required");
        }
        let mut painted = false;
        let result = sequence(
            &mut wire,
            "fresh",
            frame(),
            &AtomicBool::new(false),
            Destination::Rail,
            |cue| {
                if matches!(cue, Cue::Workspace(_)) {
                    painted = true
                }
                async move {
                    match cue {
                        Cue::Clear | Cue::Workspace(_) | Cue::Withdraw(88) => {}
                        Cue::Hold(88) => tokio::time::sleep(MIN_VISIBLE).await,
                        _ => panic!("rail scope cannot present an application or confirmation"),
                    }
                    Ok(88)
                }
            },
        )
        .await;
        assert_eq!(painted, case == "rail");
        if case == "rail" {
            assert_eq!(result, Ok(Outcome::Dispatched));
            assert_eq!(wire.calls.len(), 3);
        } else {
            assert!(result.is_err());
            assert_eq!(wire.calls.len(), 1);
        }
    }
}

#[tokio::test]
async fn only_a_visible_painted_cue_followed_by_withdrawal_can_send_one_open() {
    for send in [
        Ok(json!({"ok":true,"status":"dispatched"})),
        Err("transport"),
    ] {
        let expect = if send.is_ok() {
            Ok(Outcome::Dispatched)
        } else {
            Err("uncertain")
        };
        let mut wire = Wire {
            dispatch: send,
            ..Default::default()
        };
        let log = wire.events.clone();
        let started = Instant::now();
        let outcome = sequence(
            &mut wire,
            "fresh",
            frame(),
            &AtomicBool::new(false),
            Destination::Apps {
                confirmation: false,
            },
            |cue| {
                let log = log.clone();
                async move {
                    let message = match cue {
                        Cue::Clear => "hidden",
                        Cue::Point(_) => "painted",
                        Cue::Hold(88) => {
                            log.lock().unwrap().push("hold_started");
                            tokio::time::sleep(MIN_VISIBLE).await;
                            "held"
                        }
                        Cue::Withdraw(88) => "withdrawn",
                        _ => panic!("wrong owner"),
                    };
                    log.lock().unwrap().push(message);
                    Ok(88)
                }
            },
        )
        .await;
        println!(
            "synthetic proof=220ms interval=620ms sequence={}ms",
            started.elapsed().as_millis()
        );
        assert_eq!(outcome, expect);
        assert_eq!(
            &*log.lock().unwrap(),
            &[
                "hidden",
                "observe",
                "painted",
                "hold_started",
                "presented",
                "held",
                "withdrawn",
                "open"
            ]
        );
    }
}
#[tokio::test]
async fn cancellation_moved_host_or_unconfirmed_paint_do_not_dispatch() {
    for failure in [
        "cancel",
        "hidden",
        "moved",
        "wrong_handle",
        "too_fast",
        "not_presented",
        "no_proof",
        "timeout",
        "different_handle",
    ] {
        let stop = AtomicBool::new(false);
        let mut wire = Wire::default();
        match failure {
            "not_presented" => wire.acknowledged["status"] = json!("unknown"),
            "no_proof" => wire.acknowledged["presentation_ref"] = json!(""),
            "timeout" => wire.acknowledged["ttl_ms"] = json!(10),
            _ => {}
        }
        let outcome = sequence(
            &mut wire,
            "fresh",
            frame(),
            &stop,
            Destination::Apps {
                confirmation: false,
            },
            |cue| {
                let response = match (failure, cue) {
                    ("cancel", Cue::Point(_)) => {
                        stop.store(true, Ordering::Release);
                        Ok(88)
                    }
                    ("hidden", Cue::Point(_)) => Err("cueUnavailable"),
                    ("moved", Cue::Hold(_)) => Err("changed"),
                    ("wrong_handle", Cue::Point(_)) | ("different_handle", Cue::Hold(_)) => Ok(90),
                    _ => Ok(88),
                };
                std::future::ready(response)
            },
        )
        .await;
        assert!(outcome.is_err(), "{failure}");
        assert!(!wire.events.lock().unwrap().contains(&"open"));
    }
}
#[tokio::test]
async fn hints_failures_and_invalid_bounds_never_open_or_start_selection() {
    for (key, value) in [
        ("status", json!("missing")),
        ("status", json!("ambiguous")),
        ("status", json!("hint_only")),
        ("click_allowed", json!(false)),
        ("source", json!("manual")),
        ("context", json!("unknown")),
        ("automatic_retry", json!(true)),
        ("target_ref", json!(" ")),
        ("ttl_ms", json!(8001)),
        ("ok", json!(false)),
        ("bounds", json!({"x":950,"y":30,"width":40,"height":40})),
        ("coordinate_space", json!("logical")),
    ] {
        let mut wire = Wire::default();
        if value == "hint_only" {
            wire.observed["click_allowed"] = json!(false);
            wire.observed["target_ref"] = Value::Null;
        }
        wire.observed[key] = value;
        let result = sequence(
            &mut wire,
            "fresh",
            frame(),
            &AtomicBool::new(false),
            Destination::Apps {
                confirmation: false,
            },
            |cue| {
                assert!(matches!(cue, Cue::Clear));
                std::future::ready(Ok(88))
            },
        )
        .await;
        assert!(!matches!(result, Ok(Outcome::Dispatched)));
        assert_eq!(wire.calls.len(), 1);
    }
}

#[test]
fn parallel_launch_is_blocked_until_the_owner_releases_the_guard() {
    let first = reserve().unwrap();
    assert!(matches!(reserve(), Err("busy")));
    drop(first);
    assert!(reserve().is_ok());
}

fn proposal() -> Wire {
    let mut wire = Wire::default();
    wire.consent = Some(Ok(wire.observed.clone()));
    wire.observed = json!({"ok":true,"status":"confirmation_required","click_allowed":false,"automatic_retry":false,
        "coordinate_space":"physical_desktop_pixels","ttl_ms":20000,"proposal_ref":"one-proposal",
        "bounds":{"x":-1050,"y":50,"width":780,"height":410}});
    wire
}

#[tokio::test]
async fn no_drag_or_client_assertion_can_replace_the_confirmation_receipt() {
    let mut wire = proposal();
    let log = wire.events.clone();
    let outcome = sequence(
        &mut wire,
        "fresh",
        frame(),
        &AtomicBool::new(false),
        Destination::Apps { confirmation: true },
        |cue| {
            let log = log.clone();
            async move {
                match cue {
                    Cue::Clear => Ok(88),
                    Cue::Offer(r, deadline) => {
                        assert_eq!(
                            r,
                            Rect {
                                x: -1050,
                                y: 50,
                                width: 780,
                                height: 410
                            }
                        );
                        assert!(deadline > Instant::now());
                        log.lock().unwrap().push("offer");
                        Ok(89)
                    }
                    Cue::AwaitOffer(89, _, ready) => {
                        while !ready.load(Ordering::Acquire) {
                            tokio::time::sleep(Duration::from_millis(3)).await;
                        }
                        Ok(89)
                    }
                    Cue::CloseOffer(89) => {
                        log.lock().unwrap().push("closed");
                        Ok(89)
                    }
                    Cue::Point(_) => {
                        log.lock().unwrap().push("painted");
                        Ok(88)
                    }
                    Cue::Hold(88) => {
                        tokio::time::sleep(MIN_VISIBLE).await;
                        Ok(88)
                    }
                    Cue::Withdraw(88) => Ok(88),
                    _ => panic!("unexpected cue identity"),
                }
            }
        },
    )
    .await;
    assert_eq!(outcome, Ok(Outcome::Dispatched));
    assert_eq!(
        &*log.lock().unwrap(),
        &[
            "observe",
            "offer",
            "confirm",
            "closed",
            "painted",
            "presented",
            "open"
        ]
    );
    assert_eq!(wire.calls.len(), 4);
    assert!(wire.consent.is_none());
}

#[tokio::test]
async fn a_refused_or_invalid_plan_never_reaches_an_open_method() {
    for reason in [
        "old",
        "late",
        "outside",
        "rejected",
        "fake_click",
        "fake_token",
        "changed",
        "lost_window",
        "interrupted",
        "missing_proof",
        "wrong_owner",
    ] {
        let mut wire = proposal();
        let stop = AtomicBool::new(false);
        match reason {
            "late" => wire.observed["ttl_ms"] = json!(0),
            "outside" => wire.observed["bounds"]["x"] = json!(-5000),
            "rejected" => wire.consent = Some(Err("denied")),
            "fake_click" => wire.observed["click_allowed"] = json!(true),
            "fake_token" => wire.observed["target_ref"] = json!("not-a-grant"),
            "changed" => {
                wire.consent.as_mut().unwrap().as_mut().unwrap()["bounds"]["x"] = json!(-1200)
            }
            "missing_proof" => wire.consent = Some(Ok(json!({"status":"confirmed","ok":true}))),
            _ => {}
        }
        let result = sequence(
            &mut wire,
            "fresh",
            frame(),
            &stop,
            Destination::Apps {
                confirmation: reason != "old",
            },
            |cue| {
                let answer = match cue {
                    Cue::Clear => Ok(88),
                    Cue::Offer(..) => {
                        assert!(!matches!(
                            reason,
                            "old" | "late" | "outside" | "fake_click" | "fake_token"
                        ));
                        if reason == "interrupted" {
                            stop.store(true, Ordering::Release)
                        }
                        Ok(89)
                    }
                    Cue::AwaitOffer(..) if reason == "lost_window" => Err("changed"),
                    Cue::CloseOffer(_) if reason == "wrong_owner" => Ok(90),
                    Cue::AwaitOffer(..) | Cue::CloseOffer(_) => Ok(89),
                    _ => panic!("invalid plan reached a navigation cue"),
                };
                std::future::ready(answer)
            },
        )
        .await;
        assert!(result.is_err(), "{reason}");
        assert!(!wire.events.lock().unwrap().contains(&"open"));
        if reason == "old" || reason == "interrupted" {
            assert_eq!(wire.calls.len(), 1)
        }
    }
}

#[tokio::test]
async fn the_button_expires_independently_of_a_post_gesture_provider_reply() {
    let mut wire = proposal();
    let mut offer = wire.observed.clone();
    offer["ttl_ms"] = json!(5);
    let mut deadline = None;
    let mut display = |cue| {
        match cue {
            Cue::Offer(_, t) => deadline = Some(t),
            Cue::AwaitOffer(89, t, _) => assert!(t >= deadline.unwrap() + Duration::from_secs(7)),
            Cue::CloseOffer(89) => assert!(Instant::now() >= deadline.unwrap()),
            _ => panic!("unexpected cue"),
        }
        std::future::ready(Ok(89))
    };
    let result = confirm_proposal(
        &mut wire,
        "fresh",
        frame(),
        &AtomicBool::new(false),
        &mut display,
        88,
        offer,
    )
    .await;
    assert_eq!(result.unwrap()["status"], "unique");
    assert_eq!(wire.calls.len(), 1);
}

#[tokio::test]
async fn missing_and_ambiguous_after_confirmation_are_recoverable_without_replaying() {
    for (code, outcome) in [
        ("autoMissing", Outcome::Missing),
        ("autoAmbiguous", Outcome::Ambiguous),
    ] {
        let mut wire = proposal();
        wire.consent = Some(Err(code));
        let mut closed = false;
        let result = sequence(
            &mut wire,
            "fresh",
            frame(),
            &AtomicBool::new(false),
            Destination::Apps { confirmation: true },
            |cue| {
                std::future::ready(Ok(match cue {
                    Cue::Clear => 88,
                    Cue::Offer(..) | Cue::AwaitOffer(..) => 89,
                    Cue::CloseOffer(89) => {
                        closed = true;
                        89
                    }
                    _ => panic!("negative observation led to input"),
                }))
            },
        )
        .await;
        assert_eq!(result, Ok(outcome));
        assert!(closed);
        assert_eq!(&*wire.events.lock().unwrap(), &["observe", "confirm"]);
    }
}
