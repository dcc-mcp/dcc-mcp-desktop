//! Portable wire validation and native admission use the same decoded sizes.
use super::{instance, A};
use crate::embedded_assistant::{
    composer::{self, Attachment, AttachmentLimits, Encoding, TurnContext},
    inspection::Available,
    Failure,
};
use serde_json::{json, Value};

fn limits(caps: Value) -> AttachmentLimits {
    AttachmentLimits::for_agent(&json!({"capabilities":caps}))
}

fn project(limits: AttachmentLimits) -> Value {
    let mut composer = composer::capabilities(&instance(A, 101));
    limits.project(&mut composer);
    composer
}

fn text(data: &str) -> Attachment {
    Attachment {
        name: "notes.txt".into(),
        mime_type: "text/plain".into(),
        encoding: Encoding::Text,
        data: data.into(),
    }
}

fn image(name: &str, mime: &str, data: &str) -> Attachment {
    Attachment {
        name: name.into(),
        mime_type: mime.into(),
        encoding: Encoding::Base64,
        data: data.into(),
    }
}

#[test]
fn verified_legacy_runner_defaults_to_one_and_positive_limits_never_raise_native_ceilings() {
    let legacy = project(AttachmentLimits::for_agent(&json!({})));
    assert_eq!(legacy["maxImages"], 1);
    assert_eq!(legacy["maxAttachments"], 12);
    assert_eq!(legacy["attachmentBytes"], 4096);
    assert_eq!(legacy["imageBytes"], 1024 * 1024);
    assert_eq!(legacy["totalAttachmentBytes"], 12 * 1024 * 1024);
    assert_eq!(project(limits(json!({"reference_images":true}))), legacy);
    let native = project(limits(json!({
        "reference_images":true, "max_reference_images":200, "max_attachments":100,
        "max_reference_image_bytes":999999999, "max_total_attachment_bytes":999999999
    })));
    assert_eq!(native, composer::capabilities(&instance(A, 101)));
    assert_eq!(native["maxImages"], 12);
    let small = project(limits(json!({
        "max_attachments":3, "max_reference_images":7, "total_attachment_bytes":100,
        "max_total_attachment_bytes":60
    })));
    assert_eq!(small["maxImages"], 3);
    assert_eq!(small["maxAttachments"], 3);
    assert_eq!(small["imageBytes"], 60);
    assert_eq!(small["attachmentBytes"], 60);
    assert_eq!(small["totalAttachmentBytes"], 60);
}

#[test]
fn disabled_or_malformed_image_capabilities_preserve_plain_text_and_outline_only() {
    let host = instance(A, 101);
    let available = Available::discover(&host, |_| true);
    let turn = TurnContext {
        attachments: vec![text("notes")],
        ..Default::default()
    };
    let used = turn.validate_for_send(&host).unwrap();
    for agent in [
        json!({"capabilities":{"reference_images":false,"max_reference_images":12}}),
        json!({"capabilities":{"reference_images":"true"}}),
        json!({"capabilities":{"max_reference_images":0}}),
        json!({"capabilities":{"max_reference_images":-1}}),
        json!({"capabilities":{"max_reference_images":1.5}}),
        json!({"capabilities":{"max_reference_images":null}}),
        json!({"capabilities":{"max_reference_images":"2"}}),
        json!({"capabilities":{"max_reference_images":9007199254740992_u64}}),
        json!({"capabilities":{"max_reference_image_bytes":0}}),
        json!({"entrypoints":{"acp":{"image_input":"unknown"}}}),
        json!({"entrypoints":{"acp":{"image_input":"unsupported"}},"capabilities":{"reference_images":true}}),
        json!({"runtime_provider":{"registered":true,"capabilities":{"prompt":true,"reference_images":false}}}),
        json!({"runtime_contract":{"registered":true,"availability":{"can_submit":false},
            "capabilities":{"prompt":true,"reference_images":true}}}),
    ] {
        let limits = AttachmentLimits::for_agent(&agent);
        let mut caps = project(limits);
        assert_eq!(caps["maxImages"], 0, "{agent}");
        assert_eq!(caps["imageBytes"], 0);
        assert_eq!(limits.check(used), Ok(()));
        assert_eq!(limits.evidence_budget(used), Err(Failure::InvalidRequest));
        available.advertise(&mut caps);
        let skills = caps["skills"].as_array().unwrap();
        assert!(skills.iter().any(|s| s["inspection"] == "structure"));
        assert!(!skills.iter().any(|s| s["inspection"] == "modelViews"));
    }
}

#[test]
fn invalid_or_empty_file_and_byte_budgets_disable_all_attachments() {
    let turn = TurnContext {
        attachments: vec![text("a")],
        ..Default::default()
    };
    let used = turn.validate_for_send(&instance(A, 101)).unwrap();
    for caps in [
        Value::Null,
        json!([]),
        json!({"max_attachments":0}),
        json!({"max_attachments":true}),
        json!({"total_attachment_bytes":0}),
        json!({"max_total_attachment_bytes":"1024"}),
    ] {
        let policy = limits(caps);
        let projected = project(policy);
        for key in [
            "maxAttachments",
            "maxImages",
            "imageBytes",
            "attachmentBytes",
            "totalAttachmentBytes",
        ] {
            assert_eq!(projected[key], 0, "{key}");
        }
        assert_eq!(policy.check(used), Err(Failure::InvalidRequest));
    }
}

#[test]
fn ordered_images_and_padded_base64_share_the_total_budget_with_utf8_text() {
    let host = instance(A, 101);
    let mut turn = TurnContext {
        attachments: vec![
            image("z.png", "image/png", "iVBORw0KGgo="),
            text("猫"),
            image("a.jpg", "image/jpeg", "/9j/AA=="),
        ],
        ..Default::default()
    };
    let used = turn.validate_for_send(&host).unwrap();
    assert_eq!(
        turn.images().map(|a| a.name.as_str()).collect::<Vec<_>>(),
        ["z.png", "a.jpg"]
    );
    // Eight PNG bytes, three UTF-8 bytes and four JPEG bytes, including
    // both Base64 padding cases. Encoded character counts would overcharge.
    let policy = |total| {
        limits(json!({"reference_images":true, "max_reference_images":2,
        "max_attachments":3,"max_reference_image_bytes":8,"total_attachment_bytes":total}))
    };
    assert_eq!(policy(15).check(used), Ok(()));
    assert_eq!(policy(14).check(used), Err(Failure::InvalidRequest));
    assert_eq!(limits(json!({})).check(used), Err(Failure::InvalidRequest));
    turn.attachments[2] = image("copy.png", "image/png", "iVBORw0KGgo=");
    assert_eq!(turn.validate(&host), Err(Failure::InvalidRequest));
}

#[test]
fn text_files_and_model_evidence_consume_slots_and_decoded_bytes_together() {
    let host = instance(A, 101);
    let policy =
        limits(json!({"max_reference_images":1,"total_attachment_bytes":20,"max_attachments":2}));
    let mut turn = TurnContext {
        skill_ids: vec!["maya-model-views".into()],
        attachments: vec![text("abc")],
        ..Default::default()
    };
    let used = turn.validate_for_send(&host).unwrap();
    assert_eq!(policy.evidence_budget(used), Ok(17));
    assert_eq!(
        limits(json!({"total_attachment_bytes":3})).evidence_budget(used),
        Err(Failure::InvalidRequest)
    );
    turn.attachments.push(text("xyz"));
    assert_eq!(
        policy.evidence_budget(turn.validate_for_send(&host).unwrap()),
        Err(Failure::InvalidRequest)
    );
    turn.attachments
        .push(image("test.webp", "image/webp", "UklGRgAAAABXRUJQ"));
    assert_eq!(turn.validate(&host), Err(Failure::InvalidRequest));
    turn.skill_ids.clear();
    assert!(turn.validate_for_send(&host).is_ok());
}

#[test]
fn native_file_cap_applies_even_when_all_files_are_small_text() {
    let mut turn = TurnContext {
        attachments: (0..12).map(|_| text("n")).collect(),
        ..Default::default()
    };
    let host = instance(A, 101);
    let used = turn.validate_for_send(&host).unwrap();
    assert_eq!(limits(json!({"max_attachments":12})).check(used), Ok(()));
    assert_eq!(
        limits(json!({"max_attachments":11})).check(used),
        Err(Failure::InvalidRequest)
    );
    turn.attachments.push(text("more"));
    assert_eq!(turn.validate(&host), Err(Failure::InvalidRequest));
}
