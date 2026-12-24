#[path = "../src/embedded_assistant/model_options.rs"]
mod model_options;
use model_options::{Options, Selection};
use serde_json::json;

fn select(from: &str, to: &str) -> Selection {
    Selection {
        session_id: "session-a".to_owned(),
        expected_model_id: from.to_owned(),
        model_id: to.to_owned(),
    }
}

#[test]
fn choices_are_bounded_and_never_project_provider_metadata() {
    let rows = Options::parse(&json!({
        "models":["a","vendor/model-2:mini","a",null,{"key":"hidden"},"@default","https://example.com","bad\nid"," "],
        "provider_config":{"scope":"private"}
    }));
    assert_eq!(
        rows.menu(None),
        Some(json!({"current":"@default","models":["a","vendor/model-2:mini"]}))
    );
    let many = Options::parse(
        &json!({"models":(0..200).map(|i|format!("model-{i}")).collect::<Vec<_>>()}),
    );
    assert_eq!(
        many.menu(None).unwrap()["models"].as_array().unwrap().len(),
        128
    );
    assert!(many.menu(Some("other")).is_none());
    assert!(Options::default().menu(None).is_none());
}

#[test]
fn stale_and_unknown_choices_never_change_the_current_model() {
    let models = Options::parse(&json!({"models":["a","b"]}));
    let mut first = Some("a".to_owned());
    let second = first.clone();
    assert!(!models.apply(&mut first, &select("a", "missing")));
    assert_eq!(first, second);
    assert!(models.apply(&mut first, &select("a", "b")));
    assert!(!models.apply(&mut first, &select("a", "@default")));
    assert_eq!(first.as_deref(), Some("b"));
    assert_eq!(second.as_deref(), Some("a"));
    assert!(models.apply(&mut first, &select("b", "@default")));
    assert!(first.is_none());
}

#[test]
fn selection_carries_only_a_session_and_a_compare_and_set_pair() {
    let choice = json!({"sessionId":"session-a","modelId":"b","expectedModelId":"a"});
    assert!(serde_json::from_value::<Selection>(choice.clone()).is_ok());
    for field in ["provider", "instanceId", "headers", "persist", "global"] {
        let mut extra = choice.clone();
        extra[field] = json!("forbidden");
        assert!(serde_json::from_value::<Selection>(extra).is_err());
    }
}
