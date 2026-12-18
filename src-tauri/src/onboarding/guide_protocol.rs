//! Map the two JSONL error envelopes to closed diagnostics. Provider text is
//! inspected in memory only. It must never be forwarded to WebViews or logs.
use serde_json::Value;
type Result<T> = std::result::Result<T, &'static str>;

fn classify(text: &str, starting: bool) -> Option<&'static str> {
    let text: String = text
        .chars()
        .take(1536)
        .collect::<String>()
        .to_ascii_lowercase();
    let contains = |choices: &[&str]| choices.iter().any(|s| text.contains(s));
    if contains(&["escape hub", "execution fence", "interrupt monitor"]) {
        return Some("protection");
    }
    if contains(&[
        "interrupt",
        "revoked",
        "cancelled",
        "canceled",
        "user escape",
        "expired",
    ]) {
        return Some("interrupted");
    }
    if contains(&[
        "forbidden",
        "access denied",
        "permission denied",
        "not authorized",
        "authorization denied",
        "rejected by policy",
    ]) {
        return Some("denied");
    }
    if contains(&["timed out", "timeout", "deadline exceeded"]) {
        if starting {
            crate::startup_milestone(if text.contains("hello") {
                "guide host hello failed"
            } else if text.contains("open_session") {
                "guide host session failed"
            } else if text.contains("readiness") {
                "guide provider readiness failed"
            } else {
                "guide grant timeout"
            });
            return Some("grantTimeout");
        }
        return Some("transport");
    }
    if contains(&[
        "window changed",
        "window no longer",
        "binding mismatch",
        "target mismatch",
        "stale target",
    ]) {
        return Some("changed");
    }
    if contains(&["foreground_activation_refused", "not foreground"]) {
        return Some("focus");
    }
    if contains(&[
        "invalid params",
        "invalid arguments",
        "unsupported",
        "unknown method",
        "unknown field",
    ]) {
        return Some("protocol");
    }
    None
}

pub(super) fn decode(mut message: Value, seq: u32, starting: bool, lookup: bool) -> Result<Value> {
    if message["id"] != seq {
        return Err("protocol");
    }
    let result = &message["result"];
    let data = &result["structuredContent"];
    let outer = !message["error"].is_null();
    let failed = outer || result["isError"] == true || data["ok"] == false || !data.is_object();
    if !failed {
        return Ok(message["result"]["structuredContent"].take());
    }
    // DCC-CUA intentionally projects navigation and guide errors to a
    // policy-safe status. Do not turn that into an invented binding failure.
    match data["status"].as_str() {
        Some("navigation_refused") => {
            let failure = match data["refusal_stage"].as_str() {
                Some("authorization" | "authorization_denied") => "denied",
                Some("scope") => "protocol",
                Some("local_route") => "transport",
                Some("capability") => "runtimeMissing",
                Some("host_startup") => "grantFailed",
                Some("timeout") => "navigationTimeout",
                Some("target_unavailable") => "targetUnavailable",
                Some("profile_mismatch") => "profileMismatch",
                _ => "navigationRefused",
            };
            return Err(failure);
        }
        Some("user_interrupted") => return Err("interrupted"),
        Some("authorization_denied") => return Err("denied"),
        Some("completion_unknown") => return Err("uncertain"),
        // Newer local providers preserve a small stage code. Older, plain
        // "unavailable" replies must not be reported as explicit denials.
        Some("unavailable") if data["reason"].is_string() => {
            return Err(match data["reason"].as_str() {
                Some("target" | "modal") => "autoTarget",
                Some("shell_geometry") => "autoShellGeometry",
                Some("geometry_changed") => "autoGeometryChanged",
                Some("focus_lost") => "autoFocusLost",
                Some("occluded") => "autoOccluded",
                Some("stale") => "autoExpired",
                Some("interrupted") => "interrupted",
                Some("desktop_unavailable" | "overlay_exclusion") => "protection",
                Some("authorization") => "denied",
                Some("uia_unavailable") => "autoAccessibility",
                Some("completion_unknown") => "uncertain",
                Some("timeout") => "autoTimeout",
                Some("session" | "method" | "backend_unavailable" | "host") => "transport",
                _ => "autoUnavailable",
            })
        }
        Some("guide_refused") => return Err("guideRefused"),
        Some("region_refused") => return Err("regionRefused"),
        Some("auto_refused") => {
            return Err(match data["reason"].as_str() {
                Some("shell_geometry") => "autoShellGeometry",
                Some("geometry_changed") => "autoGeometryChanged",
                Some("focus_lost") => "autoFocusLost",
                Some("authorization") => "denied",
                Some("root_structure") => "autoRootStructure",
                Some("overlay_exclusion") => "protection",
                Some("workbench_unverified") => "autoWorkbench",
                Some("area_unverified") => "autoArea",
                Some("cards_unverified") => "autoCards",
                Some("uia_unavailable") => "autoAccessibility",
                Some("no_visible_foreign") => "autoHostHidden",
                Some("foreign_outside_area" | "foreign_too_small") => "autoArea",
                Some("foreign_path" | "foreign_image" | "foreign_signature") => "autoInstallation",
                Some(
                    "foreign_hierarchy"
                    | "foreign_identity"
                    | "foreign_parent_chain"
                    | "foreign_lineage"
                    | "cross_process_unverified",
                ) => "autoChild",
                Some("host") => "autoChild",
                Some("installation") => "autoInstallation",
                Some("target") => "autoTarget",
                Some("occluded") => "autoOccluded",
                Some("ambiguous") => "autoAmbiguous",
                Some("missing") => "autoMissing",
                Some("ocr_unavailable") => "ocrUnavailable",
                Some("changed") => "changed",
                Some("cue_unverified") => "cueUnavailable",
                Some("stale") => "autoExpired",
                Some("sensitive_context") => "autoSensitive",
                Some("input_active") => "autoInputActive",
                Some("timeout") => "autoTimeout",
                Some("interrupted") => "interrupted",
                _ => "autoRefused",
            })
        }
        Some("presentation_refused" | "cue_unavailable") => return Err("cueUnavailable"),
        Some("target_expired" | "presentation_expired") => return Err("autoExpired"),
        Some("ocr_unavailable") => return Err("ocrUnavailable"),
        _ => {}
    }
    let raw_code = message["error"]["code"].as_i64();
    if matches!(raw_code, Some(-32600 | -32601 | -32602 | -32700)) {
        return Err("protocol");
    }
    let mut kind = None;
    for item in [&message["error"], &result["error"], &data["error"], data] {
        for s in [
            item.as_str(),
            item["message"].as_str(),
            item["code"].as_str(),
            item["reason"].as_str(),
            item["status"].as_str(),
        ]
        .into_iter()
        .flatten()
        {
            if let Some(code) = classify(s, starting) {
                kind = Some(code);
                break;
            }
        }
        if kind.is_some() {
            break;
        }
    }
    if kind.is_none() {
        if let Some(parts) = result["content"].as_array() {
            kind = parts
                .iter()
                .take(4)
                .filter_map(|part| part["text"].as_str())
                .find_map(|s| classify(s, starting));
        }
    }
    if let Some(code) = kind {
        return Err(code);
    }
    // A negative observation is useful. An error or a missing envelope cannot
    // convey a fresh reference or serve as a positive authorization.
    if !outer
        && lookup
        && data["ok"] == false
        && matches!(
            data["status"].as_str(),
            Some("missing" | "ambiguous" | "unavailable")
        )
    {
        return Ok(message["result"]["structuredContent"].take());
    }
    if outer {
        return Err("transport");
    }
    if !data.is_object() {
        return Err("protocol");
    }
    if starting {
        return Err("grantFailed");
    }
    Err("cua")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn preserves_phase_without_returning_provider_data() {
        for (row, code) in [
            (
                json!({"id":1,"result":{"isError":true,"structuredContent":{"ok":false,"status":"navigation_refused","automatic_retry":false}}}),
                "navigationRefused",
            ),
            (
                json!({"id":1,"result":{"isError":true,"structuredContent":{"ok":false,"status":"guide_refused"}}}),
                "guideRefused",
            ),
            (
                json!({"id":1,"error":{"code":-32602,"message":"invalid call"}}),
                "protocol",
            ),
            (
                json!({"id":1,"error":{"message":"connection lost"}}),
                "transport",
            ),
            (
                json!({"id":1,"result":{"isError":true,"content":[{"type":"text","text":"Host hello timed out (redacted)"}]}}),
                "grantTimeout",
            ),
            (
                json!({"id":1,"result":{"isError":true,"structuredContent":{"error":"timed out while starting Escape hub"}}}),
                "protection",
            ),
            (
                json!({"id":1,"result":{"isError":true,"structuredContent":{"error":{"message":"authorization denied"}}}}),
                "denied",
            ),
            (json!({"id":1,"result":{"content":[]}}), "protocol"),
            (
                json!({"id":3,"result":{"structuredContent":{"ok":true}}}),
                "protocol",
            ),
            (
                json!({"id":1,"result":{"isError":true,"structuredContent":{"ok":false}}}),
                "grantFailed",
            ),
        ] {
            assert_eq!(decode(row, 1, true, false), Err(code))
        }
    }
    #[test]
    fn cancellation_overrides_advisory_status() {
        let mut msg = json!({"id":1,"result":{"isError":true,"structuredContent":{"ok":false,"status":"missing"}}});
        assert_eq!(
            decode(msg.clone(), 1, false, true).unwrap()["status"],
            "missing"
        );
        msg["result"]["structuredContent"]["error"] = json!("revoked");
        assert_eq!(decode(msg, 1, false, true), Err("interrupted"));
    }
}

#[test]
fn only_known_refusal_stages_are_projected_without_a_retry() {
    for (phase, code) in [
        ("authorization", "denied"),
        ("authorization_denied", "denied"),
        ("scope", "protocol"),
        ("local_route", "transport"),
        ("capability", "runtimeMissing"),
        ("host_startup", "grantFailed"),
        ("timeout", "navigationTimeout"),
        ("target_unavailable", "targetUnavailable"),
        ("profile_mismatch", "profileMismatch"),
        ("unexpected detail", "navigationRefused"),
    ] {
        let msg = serde_json::json!({"id":8,"result":{"isError":true,"structuredContent":{
            "ok":false,"status":"navigation_refused","automatic_retry":false,"refusal_stage":phase
        }}});
        assert_eq!(decode(msg, 8, true, false), Err(code));
    }
}

#[test]
fn region_errors_retain_their_closed_distinctions() {
    for status in ["missing", "ambiguous", "ocr_unavailable", "region_refused"] {
        let row = serde_json::json!({"id":5,"result":{"isError":true,"structuredContent":{"status":status,"ok":false,"click_allowed":false,"automatic_retry":false}}});
        match status {
            "region_refused" => assert_eq!(decode(row, 5, false, true), Err("regionRefused")),
            "ocr_unavailable" => assert_eq!(decode(row, 5, false, true), Err("ocrUnavailable")),
            _ => assert_eq!(decode(row, 5, false, true).unwrap()["status"], status),
        }
    }
}

#[test]
fn auto_refusal_projects_only_documented_reason_codes() {
    for (reason, code) in [
        ("root_structure", "autoRootStructure"),
        ("overlay_exclusion", "protection"),
        ("shell_geometry", "autoShellGeometry"),
        ("geometry_changed", "autoGeometryChanged"),
        ("focus_lost", "autoFocusLost"),
        ("authorization", "denied"),
        ("workbench_unverified", "autoWorkbench"),
        ("area_unverified", "autoArea"),
        ("cards_unverified", "autoCards"),
        ("uia_unavailable", "autoAccessibility"),
        ("no_visible_foreign", "autoHostHidden"),
        ("foreign_signature", "autoInstallation"),
        ("foreign_parent_chain", "autoChild"),
        ("foreign_outside_area", "autoArea"),
        ("cross_process_unverified", "autoChild"),
        ("host", "autoChild"),
        ("installation", "autoInstallation"),
        ("target", "autoTarget"),
        ("occluded", "autoOccluded"),
        ("ambiguous", "autoAmbiguous"),
        ("missing", "autoMissing"),
        ("ocr_unavailable", "ocrUnavailable"),
        ("changed", "changed"),
        ("cue_unverified", "cueUnavailable"),
        ("stale", "autoExpired"),
        ("sensitive_context", "autoSensitive"),
        ("input_active", "autoInputActive"),
        ("timeout", "autoTimeout"),
        ("interrupted", "interrupted"),
        ("unknown detail", "autoRefused"),
    ] {
        let row = serde_json::json!({"id":3,"result":{"isError":true,"structuredContent":{
            "ok":false,"status":"auto_refused","automatic_retry":false,"click_allowed":false,"reason":reason}}});
        assert_eq!(decode(row, 3, false, true), Err(code));
    }
}

#[test]
fn unavailable_transport_does_not_invent_zero_matches_or_a_refusal() {
    for (reason, expected) in [
        ("timeout", "autoTimeout"),
        ("authorization", "denied"),
        ("interrupted", "interrupted"),
        ("completion_unknown", "uncertain"),
        ("session", "transport"),
        ("opaque", "autoUnavailable"),
    ] {
        let row = serde_json::json!({"id":3,"result":{"isError":true,"structuredContent":{
            "ok":false,"status":"unavailable","reason":reason,"click_allowed":false,"automatic_retry":false}}});
        assert_eq!(decode(row, 3, false, true), Err(expected));
    }
}
