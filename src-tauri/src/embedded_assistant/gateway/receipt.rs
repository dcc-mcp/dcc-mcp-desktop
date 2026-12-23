//! One record per verified Core tool dispatch. The scoped Gateway is shared
//! by all conversations in a grant and receives no trusted session or run ID.

use super::{host_profile, project_studio_output, registered_pid, Failure, Scope};
use crate::embedded_assistant::history;
use axum::http::HeaderMap;
use cuemesh_persist::context_index::ContextRecord;
use serde_json::{json, Value};
use uuid::Uuid;

#[cfg(test)]
mod tests;

pub(super) fn check_request_id(headers: &HeaderMap, id: Uuid) -> Result<(), Failure> {
    // Legacy Gateways can omit the echo. Never accept a conflicting response.
    for value in headers.get_all("x-request-id") {
        if value.to_str().ok().and_then(|s| s.parse::<Uuid>().ok()) != Some(id) {
            return Err(Failure::GatewayUnavailable);
        }
    }
    Ok(())
}

impl Scope {
    /// Called only for a successful HTTP response, after resolving the live
    /// registration again. Arguments and raw responses never enter the index.
    pub(super) async fn confirm_call(
        &self,
        registration: &Value,
        request_id: Uuid,
        slug: &str,
        reply: &mut Value,
    ) -> Result<(), Failure> {
        self.authorize()?;
        let instance = &self.instance;
        let pid = registered_pid(registration).ok_or(Failure::InstanceUnavailable)?;
        if pid != instance.pid
            || registration["instance_id"] != json!(instance.instance_id)
            || registration["dcc_type"] != instance.dcc_type
        {
            return Err(Failure::InstanceUnavailable);
        }
        let meta = &reply["_meta"]["dcc"];
        if meta["instance_id"] != json!(instance.instance_id)
            || meta
                .get("dcc_type")
                .is_some_and(|app| app != &instance.dcc_type)
            || meta
                .get("host_pid")
                .is_some_and(|v| v.as_u64() != Some(pid.into()))
        {
            return Err(Failure::GatewayUnavailable);
        }
        // Resolve the actual dispatched action from the host allowlist. In
        // particular, inspection dispatches the scene action, not its alias.
        let profile = host_profile::for_host(&instance.dcc_type).ok_or(Failure::UnsupportedHost)?;
        let allowed = [Some(profile.scene_info), profile.scene_objects]
            .into_iter()
            .flatten()
            .any(|tool| self.full_slug(tool) == slug);
        let inspected = slug
            .strip_prefix(&self.full_slug(""))
            .is_some_and(|tool| super::super::inspection::allowed_tool(instance, tool));
        let requested = slug
            .strip_prefix(&self.full_slug(""))
            .is_some_and(|tool| super::super::skill_reads::allowed_tool(&instance.dcc_type, tool));
        if !allowed && !inspected && !requested {
            return Err(Failure::Unauthorized);
        }
        if !project_studio_output(reply) {
            return Ok(());
        }

        let client = instance.instance_id.to_string();
        let mut payload = json!({
            "scope": "instance", "instanceId": client, "dccType": instance.dcc_type,
            "pid": pid, "toolSlug": slug, "requestId": request_id, "success": true,
        });
        history::add_response_correlation(&mut payload, &reply["request_id"]);
        let record = ContextRecord {
            // The colon cannot occur in a CueMesh session identifier.
            context_id: format!("gateway:{client}"),
            client_id: client,
            record_id: request_id.to_string(),
            kind: "gatewayReceipt".into(),
            summary: format!("{slug} · PID {pid} · {request_id}"),
            created_at: chrono::Utc::now().to_rfc3339(),
            payload,
        };
        self.authorize()?;
        self.archive
            .put(&self.owner_partition(), &record)
            .await
            .map_err(|_| Failure::Unavailable)?;
        self.authorize()?;
        crate::startup_diagnostic(&format!(
            "assistant tool receipt: pid={pid} instance={} tool={slug} request={request_id}",
            instance.instance_id
        ));
        Ok(())
    }
}
