use super::*;

fn source(app: &str) -> Instance {
    Instance {
        dcc_type: app.into(),
        instance_id: Uuid::new_v4(),
        pid: 123,
    }
}

fn turn(id: &str, selection: Value) -> TurnContext {
    serde_json::from_value(
        json!({"skillIds":[id],"referenceSessionIds":[],"attachments":[],"inspection":selection}),
    )
    .unwrap()
}

#[test]
fn capabilities_depend_on_live_tools_and_never_expose_an_unrelated_dcc() {
    let instance = source("maya");
    let mut value = json!({"skills":[]});
    Available::discover(&instance, |t| t == MODEL).advertise(&mut value);
    assert_eq!(value["skills"], json!([]));
    Available::discover(&source("houdini"), |_| true).advertise(&mut value);
    assert_eq!(value["skills"], json!([]));
    Available::discover(&instance, |_| true).advertise(&mut value);
    assert_eq!(value["skills"][0]["inspection"], "structure");
    assert_eq!(value["skills"][1]["inspection"], "modelViews");
    assert!(!allowed_tool(&instance, "maya_scene__delete_object"));
}

#[test]
fn only_specific_selection_fields_and_safe_combinations_are_allowed() {
    let maya = source("maya");
    assert!(turn(
        FIELD_SKILL,
        json!({"nodeName":"|Root|char:Hero","attribute":"size"})
    )
    .validate(&maya)
    .is_ok());
    assert!(turn(FIELD_SKILL, json!({"attribute":"清晰度"}))
        .validate(&maya)
        .is_ok());
    for raw in ["*", "x[0]", "abc()", "|root||a", "a.b", "|x;delete", ""] {
        assert!(turn(FIELD_SKILL, json!({"nodeName":raw}))
            .validate(&maya)
            .is_err());
    }
    assert!(turn(MODEL_SKILL, json!({"attribute":"scaleX"}))
        .validate(&maya)
        .is_err());
    assert!(turn("maya-scene", json!({"nodeName":"hero"}))
        .validate(&maya)
        .is_err());
    assert!(turn(FIELD_SKILL, json!({}))
        .validate(&source("blender"))
        .is_err());
    let mut model = turn(MODEL_SKILL, json!({"nodeName":"hero"}));
    model.handoff_id = Some(Uuid::new_v4());
    assert!(model.validate(&maya).is_err());
    model.handoff_id = None;
    model.attachments.push(Attachment {
        name: "image.png".into(),
        data: "eA==".into(),
        encoding: Encoding::Base64,
        mime_type: "image/png".into(),
    });
    assert!(model.validate(&maya).is_err());
    assert!(serde_json::from_value::<Selection>(json!({"script":"untrusted"})).is_err());
}

#[test]
fn evidence_preserves_provenance_and_rejects_mixed_revisions() {
    let uuid = Uuid::new_v4();
    let scene = json!({"file_basename":"box.ma","up_axis":"y","linear_unit":"cm","frame":12,"modified":true,"path":"PRIVATE"});
    let input = json!({"scene":scene,"selection":{"nodes":["|box"]},"outline":{"nodes":[{"node":"|box","private":"PRIVATE"}],"truncated":true},
     "target":{"node":"|box","node_uuid":uuid,"attribute_name":"size","attribute":{"type":"string","value":"PRIVATE"},"bounds":{"size":[1,2,3]}},"unavailable":["viewport_unavailable"]});
    let projected = project_structure(&input, Some("box"), Some("size")).unwrap();
    assert!(!projected.to_string().contains("PRIVATE"));
    assert_eq!(projected["outline"]["truncated"], true);
    assert_eq!(projected["target"]["bounds"]["size"], json!([1, 2, 3]));
    assert!(project_structure(&input, Some("other"), None).is_err());
    assert!(project_structure(&input, Some("box"), Some("other_field")).is_err());
    let snapshot =
        json!({"node":"|box","node_uuid":uuid,"schema":"dcc-mesh-evidence-v1","scene":scene});
    assert!(match_views(&projected, &snapshot).is_ok());
    for (path, replacement) in [
        ("/node", json!("|renamed")),
        ("/node_uuid", json!(Uuid::new_v4())),
        ("/scene/frame", json!(13)),
        ("/scene/file_basename", json!("new.ma")),
        ("/scene/up_axis", json!("z")),
    ] {
        let mut changed = snapshot.clone();
        *changed.pointer_mut(path).unwrap() = replacement;
        assert!(match_views(&projected, &changed).is_err());
    }
}

#[test]
#[ignore = "requires a controlled host export and an empty output path"]
fn render_native_evidence_without_an_editor() {
    let dir = std::path::PathBuf::from(std::env::var_os("DCC_BUDDY_TEST_EVIDENCE_DIR").unwrap());
    let load = |name: &str| -> Value {
        let packet: Value =
            serde_json::from_slice(&std::fs::read(dir.join(name)).unwrap()).unwrap();
        assert_eq!(packet["success"], true);
        packet["context"].clone()
    };
    let facts = project_structure(
        &load("structure.json"),
        Some("|Props|Crate"),
        Some("clearance"),
    )
    .unwrap();
    let geometry = load("geometry.json");
    match_views(&facts, &geometry).unwrap();
    let (png, meta) = views::render(&geometry).unwrap();
    assert_eq!(meta["views"].as_array().unwrap().len(), 7);
    assert!(meta["unavailable"]
        .as_array()
        .unwrap()
        .iter()
        .any(|v| v == "viewport_unavailable"));
    assert_eq!(facts["target"]["attribute"]["value"], 0.375);
    let file = dir.join(format!("model-evidence-{}.png", Uuid::new_v4().simple()));
    use std::io::Write;
    std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(file)
        .unwrap()
        .write_all(&png)
        .unwrap();
    eprintln!(
        "Verified all seven projections of the selected native mesh ({} bytes)",
        png.len()
    );
}
