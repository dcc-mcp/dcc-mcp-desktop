//! Contract tests with fixture pages only. No running host is required.
#[path = "../src/embedded_assistant/catalog.rs"]
mod catalog;

use catalog::{Catalog, State};
use serde_json::{json, Value};

const INSTANCE: &str = "16e233e2-a068-4eb6-882d-d9edd675bd00";

fn page(offset: usize, name: &str) -> Value {
    let more = offset == 0;
    json!({
        "instances": [{"dcc_type":"blender","instance_id":INSTANCE,"total":2,"skill_count":2}],
        "offset":offset,"total":2,"truncated":more,"next_offset":more.then_some(1),
        "skills":[{"name":name,"loaded":!more,"status":if more {"discovered"} else {"loaded"}}]
    })
}

#[test]
fn pages_preserve_the_exact_target_and_distinguish_discovery_from_loading() {
    let mut catalog = Catalog::default();
    let query = catalog.query("blender", INSTANCE);
    assert_eq!(query["instance_id"], INSTANCE);
    assert_eq!(query["status"], "all");
    assert_eq!(query["offset"], 0);
    assert_eq!(query["response_format"], "json");
    assert!(catalog
        .append("blender", INSTANCE, &page(0, "blender-camera"))
        .unwrap());
    assert_eq!(catalog.query("blender", INSTANCE)["offset"], 1);
    assert!(!catalog
        .append("blender", INSTANCE, &page(1, "blender-scene"))
        .unwrap());
    assert_eq!(catalog.state("blender-scene"), Some(State::Loaded));
    assert_eq!(catalog.state("blender-camera"), Some(State::Discovered));
    assert_eq!(catalog.state("blender-materials"), None);
    let rows: Vec<_> = catalog
        .entries()
        .map(|(_, state)| (state.key(), state.label()))
        .collect();
    assert_eq!(
        rows,
        [("discovered", "已安装，按需加载"), ("loaded", "已加载")]
    );
}

#[test]
fn reject_ambiguous_or_inconsistent_page_ownership() {
    for (path, value) in [
        ("/instances", json!([])),
        ("/instances", json!([{}, {}])),
        ("/instances/0/instance_id", json!("16e233e2")),
        ("/instances/0/dcc_type", json!("maya")),
        ("/instances/0/skill_count", json!(3)),
        ("/offset", json!(1)),
        ("/next_offset", json!(0)),
        ("/next_offset", json!(2)),
        ("/truncated", json!(false)),
        ("/skills/0/name", json!("other/tool")),
    ] {
        let mut p = page(0, "blender-camera");
        *p.pointer_mut(path).unwrap() = value;
        assert!(
            Catalog::default().append("blender", INSTANCE, &p).is_err(),
            "{path}"
        );
    }
    for key in ["instance_id", "_instance_id", "dcc_type"] {
        let mut p = page(0, "blender-camera");
        p["skills"][0][key] = json!("other");
        assert!(
            Catalog::default().append("blender", INSTANCE, &p).is_err(),
            "{key}"
        );
    }
}

#[test]
fn reject_repeated_keys_and_changed_page_totals() {
    for (name, total) in [("a", 2), ("b", 3)] {
        let mut catalog = Catalog::default();
        catalog.append("blender", INSTANCE, &page(0, "a")).unwrap();
        let mut next = page(1, name);
        next["total"] = json!(total);
        next["instances"][0]["total"] = json!(total);
        next["instances"][0]["skill_count"] = json!(total);
        assert!(catalog.append("blender", INSTANCE, &next).is_err());
    }
}

#[test]
fn policy_filtered_catalog_accepts_post_filter_skill_count() {
    // Core's instance `total` is the full backend catalogue before the gateway
    // policy filter; `skill_count` and the page `total` are post-filter.
    let mut page = page(0, "blender-camera");
    page["instances"][0]["total"] = json!(4);
    page["instances"][0]["skill_count"] = json!(1);
    page["total"] = json!(1);
    page["truncated"] = json!(false);
    page["next_offset"] = Value::Null;
    let mut catalog = Catalog::default();
    assert!(!catalog.append("blender", INSTANCE, &page).unwrap());
    assert_eq!(catalog.state("blender-camera"), Some(State::Discovered));
}

#[test]
fn dependencies_and_conflicting_state_cannot_be_treated_as_loaded() {
    for (field, value) in [
        ("missing_dependencies", json!(["renderer"])),
        ("missing_dependencies", json!("unexpected")),
        ("loaded", json!(true)),
        ("status", json!("blocked")),
    ] {
        let mut catalog = Catalog::default();
        let mut first = page(0, "blender-camera");
        first["skills"][0][field] = value;
        catalog.append("blender", INSTANCE, &first).unwrap();
        assert_eq!(catalog.state("blender-camera"), Some(State::Unavailable));
    }
}
