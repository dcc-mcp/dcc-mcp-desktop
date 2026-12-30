//! Bounded, opt-in diagnostics. The destination belongs to the process owner.
use serde::Deserialize;
use std::sync::atomic::{AtomicU32, Ordering};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Incident {
    kind: String,
    seq: u64,
    status: u16,
    at: u64,
}

fn encode(issue: &Incident) -> Option<String> {
    if !matches!(
        issue.kind.as_str(),
        "render"
            | "uncaught"
            | "rejection"
            | "transport"
            | "credentials"
            | "request"
            | "permission"
            | "models"
            | "delivery"
            | "agent"
            | "client"
    ) || (issue.status != 0 && !(400..=599).contains(&issue.status))
    {
        return None;
    }
    let event = serde_json::json!({
        "pid": std::process::id(), "kind": issue.kind, "seq": issue.seq, "status": issue.status, "at": issue.at,
    });
    Some(format!("dcc_buddy_issue {event}"))
}

#[tauri::command]
pub(crate) fn report_client_issue(webview: tauri::Webview, issue: Incident) -> bool {
    static COUNT: AtomicU32 = AtomicU32::new(0);
    if webview.label() != "main"
        || webview.window().label() != "main"
        || std::env::var_os("DCC_MCP_DESKTOP_STARTUP_LOG").is_none()
    {
        return false;
    }
    let Some(line) = encode(&issue) else {
        return false;
    };
    if COUNT.fetch_add(1, Ordering::Relaxed) >= 256 {
        return false;
    }
    crate::startup_diagnostic(&line);
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn log_accepts_no_free_form_renderer_text() {
        let mut row = Incident {
            kind: "models".into(),
            seq: 1,
            status: 409,
            at: 42,
        };
        let line = encode(&row).unwrap();
        assert!(line.starts_with("dcc_buddy_issue "));
        assert!(!line.contains('\n'));
        row.kind = "models\nraw output".into();
        assert!(encode(&row).is_none());
        row.kind = "permission".into();
        row.status = 200;
        assert!(encode(&row).is_none());
        assert!(serde_json::from_value::<Incident>(serde_json::json!({
            "kind":"request","seq":1,"status":500,"at":42,"text":"private"
        }))
        .is_err());
    }
}
