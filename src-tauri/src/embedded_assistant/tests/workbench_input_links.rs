//! No Explorer, microphone or real DCC. The loopback fixture serves four fixed Maya tools.
use super::*;
use axum::{extract::State, routing::post};
use files::{BoundFile, LocalPath};
use std::fs;
use std::sync::atomic::AtomicUsize;

#[test]
fn literal_windows_names_and_maya_nodes_are_bounded_before_normalization() {
    for path in [
        r"C:scene.ma",
        r"\scene.ma",
        r"\\host\share\x.ma",
        r"\\?\C:\x.ma",
        r"\\.\C:\x.ma",
        "file:///C:/x.ma",
        "C:/",
        "C:/../x.ma",
        "C:/./x.ma",
        "C://x.ma",
        r"C:\a/x.ma",
        "C:/con.ma",
        "C:/nUl .ma",
        "C:/Lpt²/x.ma",
        "C:/COM0",
        "C:/CONOUT$/x.ma",
        "C:/a.ma:stream",
        "C:/a./x.ma",
        "C:/ a.ma",
        "C:/x.ma ",
        "C:/x.ma/",
        "C:/a\nb.ma",
        "C:/a\u{202e}b.ma",
        "C:/x\"y.ma",
        "C:/x'y.ma",
        "C:/a|b",
        "C:/*.ma",
    ] {
        assert!(Link::reveal(&json!(path)).is_err(), "{path:?}");
    }
    let limit = format!("C:/{}a", "中".repeat(340));
    assert_eq!(limit.len(), 1024);
    assert!(Link::reveal(&json!(limit)).is_ok());
    assert!(Link::reveal(&json!(limit + "a")).is_err());
    let scene = json!("D:/项目/Shot 01.MB");
    for object in ["pCube1", "_a:b:mesh", "|A|ns:foo|b:c_2", &"a".repeat(256)] {
        assert!(Link::select(&scene, &json!(object)).is_ok(), "{object}");
    }
    for object in [
        "",
        "|",
        "root|child",
        "|root||child",
        "|a|",
        "a::b",
        ":a",
        "a:",
        "1node",
        "ns:0x",
        "a b",
        "a.b",
        "a[0:2]",
        "a*",
        "a?",
        "a\n",
        "中",
        "a;delete",
        "a()",
        &"a".repeat(257),
    ] {
        assert!(Link::select(&scene, &json!(object)).is_err(), "{object:?}");
    }
    for path in ["<unsaved>", "scene.ma", "C:/.mb", "C:/x.ma.bak", "C:/x.mel"] {
        assert!(Link::select(&json!(path), &json!("cube")).is_err());
    }
}

fn confirmed(file: &BoundFile, current: &dyn Fn() -> bool) -> Result<LocalPath, Failure> {
    assert!(current());
    Ok(file.path.clone())
}

fn unexpected(_: &BoundFile, _: &dyn Fn() -> bool) -> Result<LocalPath, Failure> {
    panic!("a rejected link reached the native selection boundary")
}

#[tokio::test]
async fn a_link_cannot_negotiate_a_frame_or_upgrade_an_old_document() {
    let f = Fixture::new().await;
    let handshake = f.published();
    let mut action = handshake.clone();
    action["action"] = json!("revealFile");
    action["path"] = json!("C:/project/notes.txt");
    assert!(f.bind(&action).is_err());
    let frame = f.bind(&handshake).unwrap();
    assert!(frame.links.get().is_none());
    for (key, value) in [
        ("port", json!(41002)),
        ("webSha256", json!("b".repeat(64))),
        ("frameId", json!(Uuid::new_v4())),
    ] {
        let mut wrong = action.clone();
        wrong[key] = value;
        assert!(f.bind(&wrong).is_err());
    }
    let mut legacy = frame.hint.clone();
    legacy["webSha256"] = json!("0".repeat(64));
    action["webSha256"] = legacy["webSha256"].clone();
    f.grant.publish_workbench(&mut blank(), Some(legacy));
    assert!(matches!(f.bind(&action), Err(Failure::UpgradeRequired)));
    assert!(!frame.current());
}

#[tokio::test]
async fn picker_authority_cannot_escape_the_frame_or_survive_a_replaced_root() {
    let f = Fixture::new().await;
    let mut wire = f.published();
    let frame = f.bind(&wire).unwrap();
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("Project");
    let file = root.join("model.txt");
    fs::create_dir(&root).unwrap();
    fs::write(&file, b"fixture").unwrap();
    let link = || Link::reveal(&json!(file)).unwrap();
    assert!(frame.follow(&f.grant, link(), unexpected).await.is_err());
    assert_eq!(
        frame.offer(&f.grant).unwrap().actions(),
        json!(["revealFile", "selectObject"])
    );
    frame
        .remember_project(&f.grant, root.to_str().unwrap())
        .await
        .unwrap();
    let received = frame.follow(&f.grant, link(), confirmed).await.unwrap();
    assert_eq!(received, json!({"action":"revealFile","revealed":true}));
    let wrong = |_: &BoundFile, _: &dyn Fn() -> bool| LocalPath::parse("D:/elsewhere.txt");
    assert!(frame.follow(&f.grant, link(), wrong).await.is_err());
    let unconfirmed = |_: &BoundFile, _: &dyn Fn() -> bool| Err(Failure::Unavailable);
    assert!(frame.follow(&f.grant, link(), unconfirmed).await.is_err());
    let sibling = dir.path().join("Project-other");
    fs::create_dir(&sibling).unwrap();
    fs::write(sibling.join("x"), b"x").unwrap();
    let outside = Link::reveal(&json!(sibling.join("x"))).unwrap();
    assert!(frame.follow(&f.grant, outside, unexpected).await.is_err());
    fs::hard_link(sibling.join("x"), root.join("alias")).unwrap();
    let alias = Link::reveal(&json!(root.join("alias"))).unwrap();
    assert!(frame.follow(&f.grant, alias, unexpected).await.is_err());
    fs::rename(&root, dir.path().join("old")).unwrap();
    fs::create_dir(&root).unwrap();
    fs::write(&file, b"replacement").unwrap();
    assert!(frame.follow(&f.grant, link(), unexpected).await.is_err());
    wire["frameId"] = json!(Uuid::new_v4());
    let next = f.bind(&wire).unwrap();
    next.offer(&f.grant).unwrap();
    assert!(next.follow(&f.grant, link(), unexpected).await.is_err());
    assert!(frame.follow(&f.grant, link(), unexpected).await.is_err());
}

const TOOLS: [&str; 4] = [
    "maya_scene__get_session_info",
    "maya_scene__list_objects",
    "maya_scene__set_selection",
    "maya_scene__get_selection",
];
const OBJECT: &str = "|root|ns:Cube";

struct Core {
    scene: String,
    id: Uuid,
    fault: &'static str,
    searches: AtomicUsize,
    calls: Mutex<Vec<Value>>,
    after_write: Mutex<Option<Box<dyn FnOnce() + Send>>>,
}

impl Core {
    async fn fixture(
        dir: &std::path::Path,
        fault: &'static str,
    ) -> (Fixture, Arc<Self>, Arc<Frame>) {
        let scene = dir.join("Shot.ma");
        fs::write(&scene, b"fixture").unwrap();
        let core = Arc::new(Self {
            scene: scene.to_str().unwrap().into(),
            id: history_scope().instance.instance_id,
            fault,
            searches: AtomicUsize::new(0),
            calls: Mutex::new(Vec::new()),
            after_write: Mutex::new(None),
        });
        let api = Router::new()
            .route("/v1/search", post(Self::search))
            .route("/v1/describe", post(Self::describe))
            .route("/v1/call", post(Self::call))
            .fallback(|State(core): State<Arc<Self>>| async move {
                core.calls.lock().unwrap().push(json!("unexpected"));
                axum::http::StatusCode::NOT_FOUND
            })
            .with_state(core.clone());
        let fixture = Fixture::with_api(api).await;
        let frame = fixture.bind(&fixture.published()).unwrap();
        frame.offer(&fixture.grant).unwrap();
        (fixture, core, frame)
    }

    async fn search(State(core): State<Arc<Self>>, Json(body): Json<Value>) -> Json<Value> {
        assert_eq!(body["instance_id"], json!(core.id));
        let attempt = core.searches.fetch_add(1, Ordering::Relaxed);
        if core.fault == "guard_cold" && attempt == 0 {
            return Json(json!({"hits":[]}));
        }
        let hits: Vec<_> = TOOLS
            .iter()
            .map(|&name| {
                json!({
                    "instance_id":core.id,"dcc_type":"maya","skill_name":"maya-scene",
                    "tool_slug":format!("maya.{}.{name}",core.id),"backend_tool":name,
                    "loaded":core.fault != "unloaded","callable":true,
                    "requires_load_skill":core.fault == "needs_load",
                })
            })
            .collect();
        Json(json!({"hits":hits}))
    }

    async fn describe(State(core): State<Arc<Self>>, Json(body): Json<Value>) -> Json<Value> {
        let tool = TOOLS[2];
        assert_eq!(body["tool_slug"], format!("maya.{}.{tool}", core.id));
        assert_eq!(body["include_schema"], true);
        let mut result = json!({
            "record": {
                "instance_id":core.id, "dcc_type":"maya", "skill_name":"maya-scene",
                "loaded":true, "has_schema":true, "backend_tool":tool,
                "tool_slug":format!("maya.{}.{tool}", &core.id.simple().to_string()[..8])
            },
            "tool":{"name":tool,"inputSchema":{"type":"object","properties":{
                "objects":{"type":"array","items":{"type":"string"}}
            }}}
        });
        if core.fault.starts_with("guard_") {
            result["tool"]["inputSchema"]["properties"]["expected_scene_file"] =
                json!({"type":"string"});
        }
        match core.fault {
            "wrong_schema_owner" => result["record"]["instance_id"] = json!(Uuid::new_v4()),
            "malformed_schema" => {
                result["tool"]["inputSchema"]["properties"]["expected_scene_file"] = Value::Null
            }
            "wrong_tool" => result["tool"]["name"] = json!(TOOLS[3]),
            _ => {}
        }
        Json(result)
    }

    async fn call(
        State(core): State<Arc<Self>>,
        headers: HeaderMap,
        Json(body): Json<Value>,
    ) -> Json<Value> {
        let request_id = headers["x-request-id"].to_str().unwrap();
        let slug = body["tool_slug"].as_str().unwrap();
        let name = slug.strip_prefix(&format!("maya.{}.", core.id)).unwrap();
        let index = TOOLS.iter().position(|&tool| name == tool).unwrap();
        let object = core.object();
        assert_eq!(
            body["arguments"],
            match index {
                1 => json!({"object_type":"transform"}),
                2 if core.fault.starts_with("guard_") =>
                    json!({"objects":[object], "expected_scene_file":core.scene.replace('/', "\\")}),
                2 => json!({"objects":[OBJECT]}),
                _ => json!({}),
            }
        );
        let mut calls = core.calls.lock().unwrap();
        calls.push(json!(name));
        let context = match index {
            0 if (core.fault == "changed" && calls.len() > 1)
                || (core.fault == "after_scene" && calls.len() > 4) =>
            {
                json!({"scene_file":"C:/Other/Shot.ma"})
            }
            0 => json!({"scene_file":core.scene}),
            1 if core.fault == "duplicate" => {
                json!({"objects":[OBJECT, "|other|ns:Cube"],"count":2})
            }
            1 if core.fault == "missing" => json!({"objects":["Cube"],"count":1}),
            1 if core.fault == "partial" => json!({"objects":[OBJECT],"count":2}),
            1 if core.fault == "truncated" => {
                json!({"objects":[OBJECT],"count":1,"truncated":true})
            }
            1 => json!({"objects":[object],"count":1}),
            2 if core.fault.starts_with("guard_") => {
                let mut receipt = json!({"selection":[OBJECT], "count":1,
                    "scene_file": core.scene});
                match core.fault {
                    "guard_switched" => receipt["scene_file"] = json!("C:/other.ma"),
                    "guard_alias" => receipt["selection"] = json!(["|other|ns:Cube"]),
                    "guard_deep" => {
                        receipt["selection"] =
                            json!([format!("{}|ns:Cube", "|资产组:模型".repeat(100))])
                    }
                    "guard_deep_invalid" => {
                        receipt["selection"] =
                            json!([format!("{}|bad*|ns:Cube", "|group".repeat(100))])
                    }
                    "guard_legacy_echo" => receipt = json!({"selection":[OBJECT]}),
                    "guard_multi" => receipt["selection"] = json!([OBJECT, OBJECT]),
                    _ => {}
                }
                receipt
            }
            2 => {
                if let Some(change) = core.after_write.lock().unwrap().take() {
                    change();
                }
                json!({"selection":[OBJECT]})
            }
            _ if core.fault == "readback" => json!({"selection":["Cube"],"count":1}),
            _ => json!({"selection":[object],"count":1}),
        };
        let id = if core.fault == "other" {
            Uuid::new_v4()
        } else {
            core.id
        };
        let mut reply = json!({
            "_meta":{"dcc":{"instance_id":id,"dcc_type":"maya"}},
            "isError":index == 2 && core.fault == "failed",
            "structuredContent":{"success":true,"request_id":request_id,"context":context}
        });
        if index == 2 && core.fault.starts_with("guard_") {
            if core.fault == "guard_context_only" {
                reply["structuredContent"]["context"]["verified"] = json!(true);
            } else {
                reply["structuredContent"]["postcondition"] = json!({"method":"selection_readback","verified":core.fault != "guard_unverified"});
            }
        }
        match core.fault {
            "wrong_host" => reply["_meta"]["dcc"]["dcc_type"] = json!("blender"),
            "bad_pid" => reply["_meta"]["dcc"]["host_pid"] = json!(999),
            "no_receipt" => reply["structuredContent"]["request_id"] = Value::Null,
            "guard_other_receipt" if index == 2 => {
                reply["structuredContent"]["request_id"] = json!(Uuid::new_v4())
            }
            "write_error" if index == 2 => reply["structuredContent"]["success"] = json!(false),
            _ => {}
        }
        if core.fault.starts_with("guard_rest") {
            let mut result = reply["structuredContent"].take();
            result.as_object_mut().unwrap().remove("request_id");
            reply = json!({
                "_meta": reply["_meta"], "request_id":request_id,
                "validation_skipped": index == 0 || index == 3,
                "slug":name, "output":result
            });
            if index == 2 {
                match core.fault {
                    "guard_rest_duplicate" => {
                        reply["structuredContent"] = reply["output"].clone();
                        reply["structuredContent"]["request_id"] = json!(request_id);
                        reply["isError"] = json!(false);
                    }
                    "guard_rest_missing_proof" => reply["output"]["postcondition"] = Value::Null,
                    "guard_rest_skipped" => reply["validation_skipped"] = json!(true),
                    "guard_rest_wrong_tool" => reply["slug"] = json!(TOOLS[3]),
                    "guard_rest_conflict" => reply["output"]["request_id"] = json!("another"),
                    "guard_rest_wrong_request" => reply["request_id"] = json!(Uuid::new_v4()),
                    "guard_rest_error" => reply["isError"] = json!(true),
                    "guard_rest_failed" => reply["output"]["success"] = json!(false),
                    _ => {}
                }
            }
        }
        Json(reply)
    }

    fn object(&self) -> &'static str {
        if matches!(
            self.fault,
            "guard_cold" | "guard_deep" | "guard_deep_invalid"
        ) {
            "ns:Cube"
        } else {
            OBJECT
        }
    }

    fn selection(&self) -> Link {
        Link::select(
            &json!(self.scene.replace('\\', "/").to_ascii_uppercase()),
            &json!(self.object()),
        )
        .unwrap()
    }
}

#[tokio::test]
async fn only_the_exact_bound_scene_and_one_confirmed_transform_can_succeed() {
    let dir = tempfile::tempdir().unwrap();
    let (f, core, frame) = Core::fixture(dir.path(), "").await;
    assert_eq!(
        frame.offer(&f.grant).unwrap().actions(),
        json!(["revealFile", "selectObject"])
    );
    let other = Link::reveal(&json!("C:/Other/Shot.ma")).unwrap();
    assert!(frame.follow(&f.grant, other, unexpected).await.is_err());
    let saved = Link::reveal(&json!(core.scene)).unwrap();
    assert_eq!(
        frame.follow(&f.grant, saved, confirmed).await.unwrap(),
        json!({"action":"revealFile","revealed":true})
    );
    core.calls.lock().unwrap().clear();
    assert_eq!(
        frame
            .follow(&f.grant, core.selection(), unexpected)
            .await
            .unwrap(),
        json!({"action":"selectObject","selected":OBJECT})
    );
    assert_eq!(
        *core.calls.lock().unwrap(),
        [0, 1, 0, 2, 3, 0].map(|i| json!(TOOLS[i]))
    );
}

#[tokio::test]
async fn a_late_scene_skill_does_not_require_a_new_panel_or_an_automatic_retry() {
    let dir = tempfile::tempdir().unwrap();
    let (f, core, frame) = Core::fixture(dir.path(), "guard_cold").await;
    assert_eq!(core.searches.load(Ordering::Relaxed), 0);
    let first = frame.follow(&f.grant, core.selection(), unexpected).await;
    assert!(matches!(first, Err(Failure::SkillUnavailable)));
    assert_eq!(core.searches.load(Ordering::Relaxed), 1);
    assert!(core.calls.lock().unwrap().is_empty());

    // A new user click after loading the scene skill can resolve a short
    // display name even when the guarded receipt contains the full DAG.
    let next = frame
        .follow(&f.grant, core.selection(), unexpected)
        .await
        .unwrap();
    assert_eq!(next, json!({"action":"selectObject","selected":"ns:Cube"}));
    assert_eq!(core.searches.load(Ordering::Relaxed), 2);
    let calls = core.calls.lock().unwrap();
    assert_eq!(calls.iter().filter(|v| **v == TOOLS[2]).count(), 1);
}

#[tokio::test]
async fn scene_guard_is_negotiated_before_selection_and_never_downgraded_after_a_write() {
    for (fault, writes, ok) in [
        ("guard_verified", 1, true),
        ("guard_deep", 1, true),
        ("guard_deep_invalid", 1, false),
        ("guard_other_receipt", 1, false),
        ("guard_rest", 1, true),
        ("guard_rest_duplicate", 1, false),
        ("guard_rest_missing_proof", 1, false),
        ("guard_rest_skipped", 1, false),
        ("guard_rest_wrong_tool", 1, false),
        ("guard_rest_conflict", 1, false),
        ("guard_rest_wrong_request", 1, false),
        ("guard_rest_error", 1, false),
        ("guard_rest_failed", 1, false),
        ("guard_switched", 1, false),
        ("guard_alias", 1, false),
        ("guard_legacy_echo", 1, false),
        ("guard_context_only", 1, false),
        ("guard_unverified", 1, false),
        ("guard_multi", 1, false),
        ("wrong_schema_owner", 0, false),
        ("malformed_schema", 0, false),
        ("wrong_tool", 0, false),
    ] {
        let dir = tempfile::tempdir().unwrap();
        let (f, core, frame) = Core::fixture(dir.path(), fault).await;
        let result = frame.follow(&f.grant, core.selection(), unexpected).await;
        assert_eq!(result.is_ok(), ok, "{fault}");
        let calls = core.calls.lock().unwrap();
        assert_eq!(
            calls.iter().filter(|v| **v == TOOLS[2]).count(),
            writes,
            "{fault}"
        );
        assert_eq!(
            calls.iter().filter(|v| **v == TOOLS[3]).count(),
            usize::from(ok),
            "{fault}"
        );
    }
}

#[tokio::test]
async fn failed_or_unconfirmed_selection_never_replays_a_write() {
    let dir = tempfile::tempdir().unwrap();
    for fault in [
        "unloaded",
        "needs_load",
        "other",
        "wrong_host",
        "bad_pid",
        "no_receipt",
        "duplicate",
        "missing",
        "partial",
        "truncated",
        "changed",
        "after_scene",
        "failed",
        "write_error",
        "readback",
        "pid",
        "frame",
        "revoked",
        "recording",
    ] {
        let (f, core, frame) = Core::fixture(dir.path(), fault).await;
        let stale = f.stale.clone();
        let grant = f.grant.clone();
        if fault == "recording" {
            grant
                .dictation
                .simulate_frame(frame.clone(), Uuid::new_v4())
                .unwrap()("ready", "");
        }
        *core.after_write.lock().unwrap() = Some(Box::new(move || match fault {
            "pid" => stale.store(true, Ordering::Release),
            "frame" => grant.retire_workbench(),
            "revoked" => grant.scope.revoked.store(true, Ordering::Release),
            _ => {}
        }));
        assert!(
            frame
                .follow(&f.grant, core.selection(), unexpected)
                .await
                .is_err(),
            "{fault}"
        );
        let calls = core.calls.lock().unwrap();
        assert!(!calls.contains(&json!("unexpected")));
        let wrote = matches!(
            fault,
            "failed" | "write_error" | "readback" | "pid" | "frame" | "revoked" | "after_scene"
        );
        assert_eq!(
            calls.iter().filter(|v| **v == TOOLS[2]).count(),
            usize::from(wrote),
            "{fault}"
        );
        assert_eq!(
            calls.iter().filter(|v| **v == TOOLS[3]).count(),
            usize::from(matches!(fault, "readback" | "after_scene")),
            "{fault}"
        );
    }
}
