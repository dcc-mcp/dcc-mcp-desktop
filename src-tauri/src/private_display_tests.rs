use super::*;
use image::codecs::jpeg::JpegEncoder;
use serde_json::{json, Value};
use std::fs;
use tempfile::TempDir;

const INSTANCE: &str = "0123456789abcdef0123456789abcdef";
const OTHER: &str = "fedcba9876543210fedcba9876543210";
const EPOCH: u64 = 7;
const SEQ: u64 = 12;

fn scope() -> Scope {
    Scope {
        account: "account-A".into(),
        workspace: "workspace-A".into(),
        session: "session-A".into(),
    }
}

fn jpeg(width: u32, height: u32) -> String {
    let mut bytes = Vec::new();
    JpegEncoder::new(&mut bytes)
        .encode(
            &vec![120; (width * height * 3) as usize],
            width,
            height,
            image::ExtendedColorType::Rgb8,
        )
        .unwrap();
    STANDARD.encode(bytes)
}

fn signed(payload: String) -> Value {
    signed_with(payload, 0xab)
}

fn signed_with(payload: String, byte: u8) -> Value {
    // Independent fixture signer uses binary key bytes, never the hex text.
    let mut signer = Mac256::new_from_slice(&[byte; 32]).unwrap();
    signer.update(payload.as_bytes());
    json!({"payload": payload, "mac": format!("{:x}", signer.finalize().into_bytes())})
}

struct Fixture {
    root: TempDir,
    grant: Value,
    frame: Value,
}

impl Fixture {
    fn new() -> Self {
        let root = tempfile::tempdir().unwrap();
        let grant = json!({
            "scope": {"account":"account-A", "workspace":"workspace-A", "session":"session-A"},
            "instance": INSTANCE, "secret": "ab".repeat(32),
            "expiresMs": now_ms().unwrap() + 60_000, "application":"Blender",
            "runtime":"1.33.0", "pid": 123, "hwnd": 456, "display":":0", "controls":true,
        });
        let frame = json!({
            "version":1, "provider":"dcc-cua", "runtime":"1.33.0", "application":"Blender",
            "instance":INSTANCE, "pid":123, "hwnd":456, "display":":0",
            "seq":SEQ, "epoch":EPOCH, "owner":"agent", "recording":true,
            "sentMs":now_ms().unwrap(), "width":8, "height":6, "stage":"building",
            "progress":37, "ack":null, "jpeg":jpeg(8, 6),
        });
        let fixture = Self { root, grant, frame };
        fs::create_dir(fixture.channel()).unwrap();
        fixture.authorize();
        fixture.publish();
        fixture
    }

    fn path(&self) -> PathBuf {
        self.root.path().join("grants.json")
    }
    fn channel(&self) -> PathBuf {
        self.root.path().join(INSTANCE)
    }
    fn display(&self) -> PathBuf {
        self.channel().join("display.json")
    }
    fn control(&self) -> PathBuf {
        self.channel().join("control.json")
    }
    fn monitor(&self) -> Monitor {
        Monitor::new(Some(self.path()))
    }

    fn grants(&self, entries: Value) {
        fs::write(
            self.path(),
            json!({"version":1,"grants":entries}).to_string(),
        )
        .unwrap();
    }

    fn authorize(&self) {
        self.grants(json!([self.grant]));
    }

    fn publish(&self) {
        fs::write(self.display(), signed(self.frame.to_string()).to_string()).unwrap();
    }
}

fn assert_unavailable(monitor: &mut Monitor, target: &Scope) {
    assert!(monitor.list(target).unwrap_or_default().is_empty());
    assert!(monitor.frame(target, INSTANCE, 0).is_none());
    assert!(monitor
        .control(target, INSTANCE, EPOCH, Action::Pause)
        .is_none());
}

#[test]
fn flat_responses_return_only_the_authorized_fields_and_delta() {
    let f = Fixture::new();
    let mut monitor = f.monitor();
    let info = serde_json::to_value(monitor.list(&scope()).unwrap()).unwrap();
    let mut expected = f.frame.clone();
    expected.as_object_mut().unwrap().remove("jpeg");
    expected["controls"] = json!(true);
    assert_eq!(info, json!([expected]));
    for (after, jpeg) in [(0, f.frame["jpeg"].clone()), (SEQ, Value::Null)] {
        let result = monitor.frame(&scope(), INSTANCE, after).unwrap();
        expected["jpeg"] = jpeg;
        assert_eq!(serde_json::to_value(result).unwrap(), expected);
    }
}

#[test]
fn missing_revoked_or_rotated_grants_never_return_cached_data() {
    let mut f = Fixture::new();
    let mut monitor = f.monitor();
    assert_unavailable(&mut Monitor::new(None), &scope());
    assert!(monitor.frame(&scope(), INSTANCE, 0).is_some());
    f.grants(json!([]));
    assert_unavailable(&mut monitor, &scope());
    f.grant["secret"] = json!("cd".repeat(32));
    f.authorize();
    assert_unavailable(&mut monitor, &scope());
    fs::remove_file(f.path()).unwrap();
    assert_unavailable(&mut monitor, &scope());
    assert!(!f.control().exists());
}

#[test]
fn unchanged_images_still_reflect_current_control_permission() {
    let mut f = Fixture::new();
    let mut monitor = f.monitor();
    assert!(monitor.frame(&scope(), INSTANCE, 0).unwrap().info.controls);
    f.grant["controls"] = json!(false);
    f.authorize();
    let delta = monitor.frame(&scope(), INSTANCE, SEQ).unwrap();
    assert!(delta.jpeg.is_none());
    assert!(!delta.info.controls);
    assert!(monitor
        .control(&scope(), INSTANCE, EPOCH, Action::Pause)
        .is_none());
    assert!(!f.control().exists());
}

#[test]
fn revalidation_after_flush_rejects_changed_authority_and_discards_the_staged_file() {
    for change in [
        "revoked",
        "read-only",
        "epoch",
        "owner",
        "recording",
        "timeout",
    ] {
        let mut f = Fixture::new();
        let mut monitor = f.monitor();
        let directory = monitor.directory().unwrap();
        let grant = directory.authorized(&scope(), INSTANCE).unwrap();
        let (folder, _pin) = directory.channel(&grant).unwrap();
        let original = monitor.read(&grant, &folder, None).unwrap();
        assert!(Action::Pause.allowed(&original.info, EPOCH));
        let request = Control {
            version: 1,
            instance: INSTANCE,
            id: OTHER,
            epoch: EPOCH,
            action: Action::Pause,
            sent_ms: now_ms().unwrap()
                - if change == "timeout" {
                    FRAME_TTL_MS + 1
                } else {
                    0
                },
        };
        let staged = request.stage(&grant, &folder).unwrap();
        assert!(!f.control().exists());
        match change {
            "revoked" => f.grants(json!([])),
            "read-only" => {
                f.grant["controls"] = json!(false);
                f.authorize();
            }
            "epoch" => f.frame["epoch"] = json!(EPOCH + 1),
            "owner" => f.frame["owner"] = json!("paused"),
            "recording" => f.frame["recording"] = json!(false),
            "timeout" => {}
            _ => unreachable!(),
        }
        f.frame["seq"] = json!(SEQ + 1);
        f.publish();
        assert!(
            monitor
                .publish(&directory, &grant, &request, staged)
                .is_none(),
            "{change}"
        );
        assert!(!f.control().exists());
        assert_eq!(fs::read_dir(&folder).unwrap().count(), 1);
    }
}

#[test]
fn all_three_scope_fields_are_required_and_compared_verbatim() {
    let mut f = Fixture::new();
    let mut monitor = f.monitor();
    for key in ["account", "workspace", "session"] {
        for value in ["", "   ", "different", "session-a", "session-A "] {
            let mut request = f.grant["scope"].clone();
            request[key] = json!(value);
            let target: Scope = serde_json::from_value(request).unwrap();
            assert_unavailable(&mut monitor, &target);
        }
        let mut incomplete = f.grant["scope"].clone();
        incomplete.as_object_mut().unwrap().remove(key);
        assert!(serde_json::from_value::<Scope>(incomplete).is_err());
    }
    f.grant["scope"]["session"] = json!("session-A ");
    f.authorize();
    assert_unavailable(&mut monitor, &scope());
    let mut exact = scope();
    exact.session.push(' ');
    assert!(monitor.frame(&exact, INSTANCE, 0).is_some());
    f.grant["scope"]["session"] = json!("");
    f.authorize();
    exact.session.clear();
    assert_unavailable(&mut monitor, &exact);
    assert!(!f.control().exists());
}

#[test]
fn malformed_expired_and_overlong_grants_are_inert() {
    let f = Fixture::new();
    for (key, value) in [
        ("instance", json!(INSTANCE.to_uppercase())),
        ("instance", json!("../display")),
        ("secret", json!("AB".repeat(32))),
        ("secret", json!("ab".repeat(31))),
        ("expiresMs", json!(now_ms().unwrap() - 1)),
        (
            "expiresMs",
            json!(now_ms().unwrap() + GRANT_TTL_MS + 60_000),
        ),
        ("pid", json!(0)),
        ("hwnd", json!(0)),
        ("pid", json!(1.25)),
        ("controls", json!(1)),
        ("runtime", json!("1.33.rc")),
        ("runtime", json!("1.33.0.1")),
        ("display", json!("host:0")),
        ("application", json!("C:/app.exe")),
        ("application", json!("Blender\u{200b}")),
        ("unexpected", json!(true)),
    ] {
        let mut grant = f.grant.clone();
        grant[key] = value;
        f.grants(json!([grant]));
        assert_unavailable(&mut f.monitor(), &scope());
    }
    let mut entries = vec![Value::Null; MAX_GRANTS - 1];
    entries.push(f.grant.clone());
    f.grants(json!(entries));
    assert_eq!(f.monitor().list(&scope()).unwrap().len(), 1);
    entries.push(Value::Null);
    f.grants(json!(entries));
    assert_unavailable(&mut f.monitor(), &scope());
    for file in [
        json!({"version":2,"grants":[f.grant]}),
        json!({"version":1,"grants":[f.grant],"path":"ignored"}),
        json!({"version":1,"grants":null}),
    ] {
        fs::write(f.path(), file.to_string()).unwrap();
        assert_unavailable(&mut f.monitor(), &scope());
    }
}

#[test]
fn windows_rdp_display_identity_is_accepted_and_host_paths_are_rejected() {
    let mut f = Fixture::new();
    for display in ["windows-rdp-session:2", "windows-rdp-session:4294967295"] {
        f.grant["display"] = json!(display);
        f.frame["display"] = json!(display);
        f.grants(json!([f.grant.clone()]));
        f.publish();
        assert_eq!(f.monitor().list(&scope()).unwrap().len(), 1);
    }
    for display in [
        "windows-rdp-session:",
        "windows-rdp-session:-1",
        "windows-rdp-session:2x",
        "host:0",
    ] {
        f.grant["display"] = json!(display);
        f.grants(json!([f.grant.clone()]));
        assert_unavailable(&mut f.monitor(), &scope());
    }
}

#[test]
fn permission_objects_cannot_be_positional_arrays_or_duplicate_fields() {
    let f = Fixture::new();
    let g = &f.grant;
    let array = json!([
        g["scope"],
        g["instance"],
        g["secret"],
        g["expiresMs"],
        g["application"],
        g["runtime"],
        g["pid"],
        g["hwnd"],
        g["display"],
        g["controls"],
    ]);
    let mut positional_scope = g.clone();
    positional_scope["scope"] = json!(["account-A", "workspace-A", "session-A"]);
    for bad in [array, positional_scope] {
        f.grants(json!([bad]));
        assert_unavailable(&mut f.monitor(), &scope());
    }
    let duplicate = g.to_string().replacen('{', r#"{"controls":false,"#, 1);
    fs::write(
        f.path(),
        format!(r#"{{"version":1,"grants":[{duplicate}]}}"#),
    )
    .unwrap();
    assert_unavailable(&mut f.monitor(), &scope());
}

#[test]
fn a_bad_channel_does_not_hide_a_healthy_channel_or_share_its_scope() {
    let f = Fixture::new();
    let mut second = f.grant.clone();
    second["instance"] = json!(OTHER);
    let folder = f.root.path().join(OTHER);
    fs::create_dir(&folder).unwrap();
    let file = folder.join("display.json");
    let mut monitor = f.monitor();
    f.grants(json!([{"broken":true}, second, f.grant]));
    for text in ["{".to_owned(), signed(f.frame.to_string()).to_string()] {
        fs::write(&file, text).unwrap();
        let list = monitor.list(&scope()).unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].frame.instance, INSTANCE);
        assert!(monitor.frame(&scope(), OTHER, 0).is_none());
    }
    let mut other_frame = f.frame.clone();
    other_frame["instance"] = json!(OTHER);
    fs::write(&file, signed(other_frame.to_string()).to_string()).unwrap();
    assert_eq!(monitor.list(&scope()).unwrap().len(), 2);
    second["scope"]["session"] = json!("session-B");
    f.grants(json!([f.grant, second]));
    assert_eq!(monitor.list(&scope()).unwrap().len(), 1);
    assert!(monitor.frame(&scope(), OTHER, 0).is_none());
    assert!(monitor
        .control(&scope(), OTHER, EPOCH, Action::Pause)
        .is_none());
    let other_scope = Scope {
        session: "session-B".into(),
        ..scope()
    };
    assert!(monitor.frame(&other_scope, OTHER, 0).is_none());
    second["secret"] = json!("cd".repeat(32));
    f.grants(json!([f.grant, second]));
    assert!(monitor.frame(&other_scope, OTHER, 0).is_none());
    fs::write(
        &file,
        signed_with(other_frame.to_string(), 0xcd).to_string(),
    )
    .unwrap();
    assert!(monitor.frame(&other_scope, OTHER, 0).is_some());
    second["instance"] = json!(INSTANCE);
    f.grants(json!([f.grant, second]));
    assert_unavailable(&mut monitor, &scope());
    assert_unavailable(&mut monitor, &other_scope);
}

#[test]
fn authentication_covers_exact_utf8_payload_and_both_hex_and_shape() {
    let f = Fixture::new();
    let text = serde_json::to_string_pretty(&f.frame).unwrap();
    let original = signed(text.clone());
    fs::write(f.display(), original.to_string()).unwrap();
    assert!(f.monitor().frame(&scope(), INSTANCE, 0).is_some());
    for (key, value) in [
        ("payload", json!(text + " ")),
        ("payload", f.frame.clone()),
        ("mac", json!("ab".repeat(32))),
        (
            "mac",
            json!(original["mac"].as_str().unwrap().to_uppercase()),
        ),
        ("mac", json!("a".repeat(63))),
        ("mac", json!("0".repeat(63) + "g")),
        ("path", json!("display.json")),
    ] {
        let mut altered = original.clone();
        altered[key] = value;
        fs::write(f.display(), altered.to_string()).unwrap();
        assert_unavailable(&mut f.monitor(), &scope());
    }
    let duplicate = f.frame.to_string().replacen('{', r#"{"pid":123,"#, 1);
    fs::write(f.display(), signed(duplicate).to_string()).unwrap();
    assert_unavailable(&mut f.monitor(), &scope());
}

#[test]
fn signed_frames_still_require_complete_identity_and_valid_metadata() {
    let f = Fixture::new();
    for (key, value) in [
        ("version", json!(2)),
        ("provider", json!("other")),
        ("instance", json!(OTHER)),
        ("application", json!("Maya")),
        ("runtime", json!("1.32.0")),
        ("pid", json!(124)),
        ("hwnd", json!(457)),
        ("display", json!(":1")),
        ("owner", json!("admin")),
        ("owner", json!({"agent":null})),
        ("recording", json!("true")),
        ("stage", json!("../../file")),
        ("stage", json!("a".repeat(65))),
        ("progress", json!(101)),
        ("progress", json!(1.5)),
        ("controls", json!(true)),
        ("secret", json!("hidden")),
        ("ack", json!(false)),
        ("ack", f.grant["secret"].clone()),
        ("ack", json!(r"C:\user\file.json")),
        ("seq", json!(-1)),
        ("epoch", json!(-1)),
        ("sentMs", json!(now_ms().unwrap() - FRAME_TTL_MS - 1)),
        ("sentMs", json!(now_ms().unwrap() + CLOCK_SKEW_MS + 60_000)),
        ("sentMs", json!(u64::MAX)),
    ] {
        let mut frame = f.frame.clone();
        frame[key] = value;
        fs::write(f.display(), signed(frame.to_string()).to_string()).unwrap();
        assert_unavailable(&mut f.monitor(), &scope());
    }
    for key in f.frame.as_object().unwrap().keys() {
        let mut incomplete = f.frame.clone();
        incomplete.as_object_mut().unwrap().remove(key);
        fs::write(f.display(), signed(incomplete.to_string()).to_string()).unwrap();
        assert!(
            f.monitor().frame(&scope(), INSTANCE, 0).is_none(),
            "missing {key}"
        );
    }
    assert!(fresh(6_500, 10_000));
    assert!(fresh(11_000, 10_000));
    assert!(!fresh(6_499, 10_000));
    assert!(!fresh(11_001, 10_000));
}

#[test]
fn jpeg_header_size_and_input_limits_apply_even_when_the_image_is_omitted() {
    let f = Fixture::new();
    for (key, value) in [
        ("jpeg", json!("data:image/jpeg;base64,/9j/2Q==")),
        ("jpeg", json!(STANDARD.encode([0xff, 0xd8, 0xff, 0xd9]))),
        ("jpeg", json!(STANDARD.encode(b"not a jpeg"))),
        ("jpeg", json!(jpeg(8, 7))),
        ("width", json!(0)),
        ("height", json!(0)),
        ("width", json!(1601)),
        ("height", json!(1201)),
    ] {
        let mut frame = f.frame.clone();
        frame[key] = value;
        fs::write(f.display(), signed(frame.to_string()).to_string()).unwrap();
        assert!(f.monitor().frame(&scope(), INSTANCE, SEQ).is_none());
        assert_unavailable(&mut f.monitor(), &scope());
    }
    f.publish();
    for file in [f.display(), f.path()] {
        let original = fs::read(&file).unwrap();
        let mut padded = original.clone();
        padded.resize(MAX_BYTES as usize, b' ');
        fs::write(&file, &padded).unwrap();
        assert!(f.monitor().frame(&scope(), INSTANCE, SEQ).is_some());
        padded.push(b' ');
        fs::write(&file, &padded).unwrap();
        assert_unavailable(&mut f.monitor(), &scope());
        fs::write(&file, original).unwrap();
    }
}

#[test]
fn an_observed_frame_cannot_be_replaced_with_an_older_or_rewritten_frame() {
    let mut f = Fixture::new();
    let mut monitor = f.monitor();
    assert!(monitor.frame(&scope(), INSTANCE, SEQ).is_some());
    let original = f.frame.clone();
    for (seq, epoch, sent) in [
        (SEQ - 1, EPOCH, original["sentMs"].as_u64().unwrap()),
        (SEQ, EPOCH, original["sentMs"].as_u64().unwrap()),
        (SEQ + 1, EPOCH - 1, original["sentMs"].as_u64().unwrap()),
        (SEQ + 1, EPOCH, original["sentMs"].as_u64().unwrap() - 1),
    ] {
        f.frame["progress"] = json!(55);
        f.frame["seq"] = json!(seq);
        f.frame["epoch"] = json!(epoch);
        f.frame["sentMs"] = json!(sent);
        f.publish();
        assert_unavailable(&mut monitor, &scope());
    }
    f.frame = original.clone();
    f.frame["seq"] = json!(SEQ + 1);
    f.frame["owner"] = json!("closed");
    f.publish();
    assert_unavailable(&mut monitor, &scope());
    f.frame = original;
    f.frame["seq"] = json!(SEQ + 2);
    f.publish();
    assert_unavailable(&mut monitor, &scope());
}

#[test]
fn only_the_main_webview_at_an_internal_origin_can_invoke() {
    let dev = Url::parse("http://127.0.0.1:1420/").unwrap();
    for origin in [
        "tauri://localhost/index.html",
        "http://tauri.localhost/",
        "https://tauri.localhost/",
    ] {
        let url = Url::parse(origin).unwrap();
        assert!(local_main("main", "main", &url, None));
        assert!(!local_main("main", "tray", &url, None));
        assert!(!local_main("assistant-preview", "main", &url, None));
    }
    assert!(!local_main("main", "main", &dev, None));
    assert!(local_main("main", "main", &dev, Some(&dev)));
    for origin in [
        "https://example.invalid/",
        "https://tauri.localhost.example.invalid/",
        "https://user@tauri.localhost/",
        "tauri://other/",
        "file:///index.html",
        "http://tauri.localhost:1420/",
        "http://127.0.0.1:1421/",
        "http://localhost:1420/",
        "https://dcc-assistant-preview.localhost/",
    ] {
        assert!(!local_main(
            "main",
            "main",
            &Url::parse(origin).unwrap(),
            Some(&dev)
        ));
    }
}

#[test]
fn no_raw_input_paths_or_extra_ipc_arguments_are_accepted() {
    let f = Fixture::new();
    let args =
        json!({"scope": f.grant["scope"], "instance":INSTANCE, "epoch":EPOCH, "action":"pause"});
    let keys = &["scope", "instance", "epoch", "action"];
    assert!(exact_arguments(&InvokeBody::Json(args.clone()), keys));
    assert!(!exact_arguments(&InvokeBody::Raw(vec![0; 4]), keys));
    for name in [
        "path", "event", "x", "y", "key", "secret", "webview", "request",
    ] {
        let mut extra = args.clone();
        extra[name] = json!(0);
        assert!(!exact_arguments(&InvokeBody::Json(extra), keys));
        let mut target = f.grant["scope"].clone();
        target[name] = json!("injected");
        assert!(serde_json::from_value::<Scope>(target).is_err());
    }
    for action in [
        "Pause", "force", "click", "keyboard", "orbit", "../pause", "front ",
    ] {
        assert!(serde_json::from_value::<Action>(json!(action)).is_err());
    }
    for instance in [OTHER, "../grants.json", "display.json", ".", ""] {
        assert!(f.monitor().frame(&scope(), instance, 0).is_none());
        assert!(f
            .monitor()
            .control(&scope(), instance, EPOCH, Action::Pause)
            .is_none());
    }
    assert!(!f.control().exists());
}

fn verify_request(f: &Fixture, id: &str, action: &str) {
    assert!(lower_hex(id, 32));
    let envelope: Value = serde_json::from_slice(&fs::read(f.control()).unwrap()).unwrap();
    let text = envelope["payload"].as_str().unwrap();
    assert_eq!(envelope, signed(text.to_owned()));
    let payload: Value = serde_json::from_str(text).unwrap();
    let sent = payload["sentMs"].as_u64().unwrap();
    assert!(fresh(sent, now_ms().unwrap()));
    assert_eq!(
        payload,
        json!({
            "version":1, "instance":INSTANCE, "id":id, "epoch":EPOCH,
            "action":action, "sentMs":sent,
        })
    );
}

#[test]
fn acknowledgements_are_publisher_state_and_do_not_delete_pending_requests() {
    let mut f = Fixture::new();
    let mut monitor = f.monitor();
    let id = monitor
        .control(&scope(), INSTANCE, EPOCH, Action::Pause)
        .unwrap();
    let before = monitor.frame(&scope(), INSTANCE, SEQ).unwrap();
    assert!(before.info.frame.ack.is_none());
    assert!(before.info.frame.owner == Owner::Agent);
    f.frame["owner"] = json!("paused");
    f.frame["ack"] = json!(id);
    f.frame["epoch"] = json!(EPOCH + 1);
    f.frame["seq"] = json!(SEQ + 1);
    f.publish();
    let confirmed = monitor.frame(&scope(), INSTANCE, SEQ).unwrap();
    assert_eq!(confirmed.info.frame.ack.as_deref(), Some(id.as_str()));
    assert!(confirmed.info.frame.owner == Owner::Paused);
    assert!(confirmed.jpeg.is_some());
    assert!(monitor
        .control(&scope(), INSTANCE, EPOCH + 1, Action::Take)
        .is_none());
    verify_request(&f, &id, "pause");
    fs::remove_file(f.control()).unwrap();
    assert!(monitor
        .control(&scope(), INSTANCE, EPOCH, Action::Take)
        .is_none());
    f.frame["ack"] = json!("accepted");
    f.frame["seq"] = json!(SEQ + 2);
    f.publish();
    assert!(monitor
        .control(&scope(), INSTANCE, EPOCH + 1, Action::Take)
        .is_some());
}

#[test]
fn the_entire_action_matrix_requires_recording_permission_and_current_epoch() {
    let mut f = Fixture::new();
    let mut monitor = f.monitor();
    for (i, (owner, stage, allowed)) in [
        ("agent", "building", &["pause"][..]),
        ("agent", "verified", &["pause"][..]),
        ("paused", "building", &["take", "resume"][..]),
        ("paused", "verified", &["take", "resume"][..]),
        ("human", "building", &["resume"][..]),
        (
            "human",
            "verified",
            &["resume", "front", "side", "perspective"][..],
        ),
        ("closed", "verified", &[][..]),
    ]
    .into_iter()
    .enumerate()
    {
        f.frame["owner"] = json!(owner);
        f.frame["stage"] = json!(stage);
        f.frame["seq"] = json!(SEQ + i as u64);
        f.publish();
        for name in ["pause", "take", "resume", "front", "side", "perspective"] {
            let action: Action = serde_json::from_value(json!(name)).unwrap();
            assert!(monitor
                .control(&scope(), INSTANCE, EPOCH + 1, action)
                .is_none());
            let result = monitor.control(&scope(), INSTANCE, EPOCH, action);
            assert_eq!(
                result.is_some(),
                allowed.contains(&name),
                "{owner} {stage} {name}"
            );
            if let Some(id) = result {
                verify_request(&f, &id, name);
                fs::remove_file(f.control()).unwrap();
            }
            assert!(!f.control().exists());
        }
    }
}

#[test]
fn read_only_and_nonrecording_displays_are_visible_but_never_controllable() {
    let mut f = Fixture::new();
    let mut monitor = f.monitor();
    for (i, (controls, recording)) in [(false, true), (true, false), (false, false)]
        .into_iter()
        .enumerate()
    {
        f.grant["controls"] = json!(controls);
        f.authorize();
        f.frame["recording"] = json!(recording);
        f.frame["seq"] = json!(SEQ + i as u64);
        f.publish();
        let frame = monitor.frame(&scope(), INSTANCE, 0).unwrap();
        assert_eq!(frame.info.controls, controls);
        assert_eq!(frame.info.frame.recording, recording);
        assert!(monitor
            .control(&scope(), INSTANCE, EPOCH, Action::Pause)
            .is_none());
        assert!(!f.control().exists());
    }
}

#[test]
fn independent_writers_publish_one_complete_request_and_never_replace_a_pending_file() {
    const WRITERS: usize = 8;
    let f = Fixture::new();
    let barrier = std::sync::Barrier::new(WRITERS);
    let ids = std::thread::scope(|threads| {
        let writers: Vec<_> = (0..WRITERS)
            .map(|_| {
                threads.spawn(|| {
                    let mut monitor = f.monitor();
                    barrier.wait();
                    monitor.control(&scope(), INSTANCE, EPOCH, Action::Pause)
                })
            })
            .collect();
        writers
            .into_iter()
            .filter_map(|worker| worker.join().unwrap())
            .collect::<Vec<_>>()
    });
    assert_eq!(ids.len(), 1);
    verify_request(&f, &ids[0], "pause");
    assert_eq!(fs::read_dir(f.channel()).unwrap().count(), 2);
    let before = fs::read(f.control()).unwrap();
    assert!(f
        .monitor()
        .control(&scope(), INSTANCE, EPOCH, Action::Pause)
        .is_none());
    assert_eq!(fs::read(f.control()).unwrap(), before);
    fs::remove_file(f.control()).unwrap();
    let next = f
        .monitor()
        .control(&scope(), INSTANCE, EPOCH, Action::Pause)
        .unwrap();
    assert_ne!(next, ids[0]);
    verify_request(&f, &next, "pause");
}

#[test]
fn only_a_literal_local_absolute_grants_file_can_authorize_a_display() {
    let f = Fixture::new();
    for path in [
        PathBuf::from("grants.json"),
        PathBuf::from("file:///tmp/grants.json"),
        PathBuf::from("https://example.invalid/grants.json"),
        PathBuf::from(r"\\example.invalid\share\grants.json"),
        PathBuf::from("//example.invalid/share/grants.json"),
        PathBuf::from(r"\\?\D:\test\grants.json"),
        PathBuf::from(r"\\.\pipe\grants.json"),
        f.root.path().join("./grants.json"),
        f.channel().join("../grants.json"),
        f.root.path().join("grants.json:stream"),
        f.root.path().join("grants.json."),
        f.root.path().join("GRANTS.JSON"),
        f.root.path().join("other.json"),
    ] {
        assert!(Directory::from_grants(&path).is_none(), "{path:?}");
    }
    assert!(Directory::from_grants(&f.path()).is_some());
}

#[test]
fn hard_linked_grants_and_displays_are_rejected() {
    let f = Fixture::new();
    let alias = f.root.path().join("alias.json");
    for file in [f.display(), f.path()] {
        fs::hard_link(&file, &alias).unwrap();
        assert_unavailable(&mut f.monitor(), &scope());
        fs::remove_file(&alias).unwrap();
    }
}

#[test]
fn symlinks_in_the_path_or_at_either_endpoint_cannot_redirect_reads_or_writes() {
    #[cfg(windows)]
    use std::fs::remove_dir as unlink_dir;
    #[cfg(unix)]
    use std::fs::remove_file as unlink_dir;
    #[cfg(unix)]
    use std::os::unix::fs::{symlink as symlink_dir, symlink as symlink_file};
    #[cfg(windows)]
    use std::os::windows::fs::{symlink_dir, symlink_file};
    let f = Fixture::new();
    let outside = tempfile::tempdir().unwrap();
    let alias = outside.path().join("alias");
    symlink_dir(f.root.path(), &alias).unwrap();
    assert_unavailable(&mut Monitor::new(Some(alias.join("grants.json"))), &scope());
    unlink_dir(&alias).unwrap();
    fs::rename(f.channel(), &alias).unwrap();
    symlink_dir(&alias, f.channel()).unwrap();
    assert_unavailable(&mut f.monitor(), &scope());
    assert!(!alias.join("control.json").exists());
    unlink_dir(f.channel()).unwrap();
    fs::rename(&alias, f.channel()).unwrap();
    for file in [f.display(), f.path()] {
        fs::rename(&file, &alias).unwrap();
        symlink_file(&alias, &file).unwrap();
        assert_unavailable(&mut f.monitor(), &scope());
        fs::remove_file(&file).unwrap();
        fs::rename(&alias, &file).unwrap();
    }
    fs::write(&alias, b"sentinel").unwrap();
    symlink_file(&alias, f.control()).unwrap();
    assert!(f
        .monitor()
        .control(&scope(), INSTANCE, EPOCH, Action::Pause)
        .is_none());
    assert_eq!(fs::read(alias).unwrap(), b"sentinel");
    assert!(f.control().is_symlink());
}

#[test]
fn scopes_for_reuses_grant_checks_and_excludes_duplicate_instances() {
    let f = Fixture::new();
    let mut monitor = f.monitor();
    assert_eq!(monitor.scopes_for(&scope()), Some(vec![scope()]));

    let wrong = Scope {
        account: "account-B".into(),
        workspace: "workspace-A".into(),
        session: "session-A".into(),
    };
    assert_eq!(monitor.scopes_for(&wrong), Some(Vec::new()));

    let invalid = Scope {
        account: "   ".into(),
        workspace: "workspace-A".into(),
        session: "session-A".into(),
    };
    assert!(monitor.scopes_for(&invalid).is_none());

    // Duplicate instance entries must be rejected just like Directory::grants.
    let mut duplicate = f.grant.clone();
    duplicate["scope"] = serde_json::to_value(wrong).unwrap();
    f.grants(json!([f.grant, duplicate]));
    assert_eq!(monitor.scopes_for(&scope()), Some(Vec::new()));
}

#[test]
fn showcase_enabled_requires_both_grants_and_scope_flags() {
    assert!(!showcase_enabled(false, false));
    assert!(!showcase_enabled(true, false));
    assert!(!showcase_enabled(false, true));
    assert!(showcase_enabled(true, true));
}
