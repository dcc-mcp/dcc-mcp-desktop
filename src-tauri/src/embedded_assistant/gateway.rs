//! Adapt CueMesh Studio's short slugs to Core's full-UUID REST contract.

use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use std::time::Instant;

use axum::{
    extract::{DefaultBodyLimit, State},
    http::{header, HeaderMap, StatusCode},
    routing::{get, post},
    Json, Router,
};
use cuemesh_persist::context_index::ContextIndex;
use reqwest::{Client, Method};
use serde_json::{json, Value};
use tokio::{net::TcpListener, task::JoinHandle};
use uuid::Uuid;

use super::{host_profile, loopback_host, secret, Failure, Instance};

mod agent_projection;
mod handoff_projection;
mod receipt;
mod skill_catalog;

const INSPECT_INSTANCE: &str = "dcc_diagnostics__get_instance_info";

pub(super) struct ScopedListener(pub JoinHandle<()>);

impl Drop for ScopedListener {
    fn drop(&mut self) {
        self.0.abort();
    }
}

#[derive(Clone)]
pub(super) struct Gateway {
    pub client: Client,
    pub base: String,
}

impl Gateway {
    async fn request(
        &self,
        method: Method,
        path: &str,
        body: Option<Value>,
        dispatch: Option<Uuid>,
    ) -> Result<(StatusCode, Value), Failure> {
        let mut request = self
            .client
            .request(method, format!("{}{path}", self.base))
            .header(header::ACCEPT, "application/json");
        if let Some(body) = body {
            request = request.json(&body);
        }
        if let Some(id) = dispatch {
            request = request.header("x-request-id", id.to_string());
        }
        let response = request
            .send()
            .await
            .map_err(|_| Failure::GatewayUnavailable)?;
        if let Some(id) = dispatch {
            receipt::check_request_id(response.headers(), id)?;
        }
        let status = response.status();
        let payload = response
            .json()
            .await
            .map_err(|_| Failure::GatewayUnavailable)?;
        Ok((status, payload))
    }

    pub async fn resolve(&self, instance: &Instance) -> Result<Value, Failure> {
        let (status, payload) = self
            .request(Method::GET, "/v1/instances", None, None)
            .await?;
        let rows = payload["instances"]
            .as_array()
            .filter(|_| status.is_success())
            .ok_or(Failure::GatewayUnavailable)?;
        select_instance(rows, instance)
    }
}

fn registered_pid(row: &Value) -> Option<u32> {
    // The service PID may belong to a sidecar. Only use it for legacy
    // registrations that have no host identity in either projection.
    let mut declared = [&row["host_pid"], &row["lifecycle"]["host_pid"]]
        .into_iter()
        .filter(|pid| !pid.is_null());
    let host = match declared.next() {
        Some(pid) => pid,
        None if row["lifecycle"]["role"] == "per-dcc-sidecar"
            || row["metadata"]["dcc_mcp_role"] == "per-dcc-sidecar"
            || row["lifecycle"]["host_bound"] == true
            || row["lifecycle"]["sidecar_pid"] == row["pid"] =>
        {
            return None
        }
        None => &row["pid"],
    };
    if declared.any(|pid| pid != host) {
        return None;
    }
    u32::try_from(host.as_u64()?).ok().filter(|pid| *pid != 0)
}

fn local_route(value: &Value) -> bool {
    // Legacy registrations can omit one or both HTTP endpoints. A supplied
    // route must stay local, including the separate skill discovery endpoint.
    if value.is_null() || value == "" {
        return true;
    }
    value
        .as_str()
        .and_then(|url| reqwest::Url::parse(url).ok())
        .is_some_and(|url| {
            matches!(url.scheme(), "http" | "https")
                && url.host_str().is_some_and(loopback_host)
                && url.port() != Some(0)
                && url.username().is_empty()
                && url.password().is_none()
                && url.query().is_none()
                && url.fragment().is_none()
        })
}

fn select_instance(rows: &[Value], instance: &Instance) -> Result<Value, Failure> {
    let id = instance.instance_id.to_string();
    let mut matches = rows.iter().filter(|row| row["instance_id"] == id);
    let row = matches.next().ok_or(Failure::InstanceUnavailable)?;
    let host = row["host"].as_str().unwrap_or_default();
    if matches.next().is_some()
        || row["dcc_type"] != instance.dcc_type
        || row["stale"] != false
        || !matches!(row["status"].as_str(), Some("available" | "busy"))
        || !loopback_host(host)
        || !local_route(&row["mcp_url"])
        || !local_route(&row["discovery_mcp_url"])
        || registered_pid(row) != Some(instance.pid)
    {
        return Err(Failure::InstanceUnavailable);
    }
    let short = instance.instance_id.simple().to_string()[..8].to_owned();
    if row["instance_short"] != short {
        return Err(Failure::GatewayUnavailable);
    }
    Ok(row.clone())
}

fn verify_registration(bound: &Value, current: &Value) -> Result<(), Failure> {
    // Core can load skills through the discovery endpoint even when the
    // advertised MCP URL is unchanged. Bind every route to the original grant.
    for field in [
        "host",
        "port",
        "pid",
        "host_pid",
        "launch_id",
        "started_at",
        "mcp_url",
        "discovery_mcp_url",
    ] {
        if current[field] != bound[field] {
            return Err(Failure::InstanceUnavailable);
        }
    }
    Ok(())
}

#[derive(Clone)]
pub(super) struct Scope {
    pub gateway: Gateway,
    pub archive: ContextIndex,
    pub instance: Instance,
    pub registration: Value,
    pub expiry: Instant,
    pub revoked: Arc<AtomicBool>,
}

impl Scope {
    pub fn authorize(&self) -> Result<(), Failure> {
        if self.revoked.load(Ordering::Acquire) {
            return Err(Failure::Unauthorized);
        }
        if Instant::now() >= self.expiry {
            return Err(Failure::Expired);
        }
        Ok(())
    }

    pub async fn resolve(&self) -> Result<Value, Failure> {
        self.authorize()?;
        let current = self.gateway.resolve(&self.instance).await?;
        verify_registration(&self.registration, &current)?;
        self.authorize()?;
        Ok(current)
    }

    pub async fn listen(self) -> Result<(String, ScopedListener), Failure> {
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .map_err(|_| Failure::Unavailable)?;
        let addr = listener.local_addr().map_err(|_| Failure::Unavailable)?;
        let prefix = format!("/{}", secret());
        let base = format!("http://{addr}{prefix}");
        let router = Router::new()
            .route(&format!("{prefix}/v1/instances"), get(instances))
            .route(&format!("{prefix}/v1/skills"), get(skills))
            .route(&format!("{prefix}/v1/list_skills"), post(scoped_catalog))
            .route(&format!("{prefix}/v1/load_skill"), post(load))
            .route(&format!("{prefix}/v1/call"), post(call))
            .layer(DefaultBodyLimit::max(16 * 1024))
            .with_state(self);
        let task = tokio::spawn(async move {
            let _ = axum::serve(listener, router).await;
        });
        Ok((base, ScopedListener(task)))
    }

    fn slug_prefix(&self) -> String {
        format!(
            "{}.{}.",
            self.instance.dcc_type,
            self.registration["instance_short"]
                .as_str()
                .unwrap_or_default()
        )
    }

    fn exact_tool(&self, slug: &str) -> Option<String> {
        let tool = slug.strip_prefix(&self.slug_prefix())?;
        let profile = host_profile::for_host(&self.instance.dcc_type)?;
        (tool == profile.scene_info
            || Some(tool) == profile.scene_objects
            || tool == INSPECT_INSTANCE)
            .then(|| self.full_slug(tool))
    }

    fn full_slug(&self, tool: &str) -> String {
        format!(
            "{}.{}.{tool}",
            self.instance.dcc_type, self.instance.instance_id
        )
    }

    async fn load_scene_skill(&self) -> Result<(StatusCode, Value), Failure> {
        let app = &self.instance.dcc_type;
        let skill = host_profile::for_host(app)
            .ok_or(Failure::UnsupportedHost)?
            .skill;
        let id = self.instance.instance_id.to_string();
        self.authorize()?;
        let (status, value) = self
            .gateway
            .request(
                Method::POST,
                "/v1/load_skill",
                Some(json!({
                    "instance_id": id, "dcc_type": app, "skill_name": skill, "response_format": "json"
                })),
                None,
            )
            .await?;
        // The Core action may already have run, but an expired/revoked grant
        // must not receive a successful response.
        self.authorize()?;
        if status.is_success() && value["instance_id"] != id {
            return Err(Failure::GatewayUnavailable);
        }
        Ok((status, value))
    }

    async fn call_scene_info(&self) -> Result<(StatusCode, Value), Failure> {
        let (status, loaded) = self.load_scene_skill().await?;
        if !status.is_success() || loaded["loaded"] != true {
            return Err(Failure::InstanceUnavailable);
        }
        self.resolve().await?;
        let profile =
            host_profile::for_host(&self.instance.dcc_type).ok_or(Failure::UnsupportedHost)?;
        self.call_exact(&self.full_slug(profile.scene_info), json!({}))
            .await
    }

    async fn call_exact(
        &self,
        slug: &str,
        arguments: Value,
    ) -> Result<(StatusCode, Value), Failure> {
        let (status, output, _) = self.call_with_id(slug, arguments).await?;
        Ok((status, output))
    }

    async fn call_with_id(
        &self,
        slug: &str,
        arguments: Value,
    ) -> Result<(StatusCode, Value, Uuid), Failure> {
        self.authorize()?;
        let request_id = Uuid::new_v4();
        let (status, mut value) = self
            .gateway
            .request(
                Method::POST,
                "/v1/call",
                Some(
                    json!({ "tool_slug": slug, "arguments": arguments, "response_format": "json" }),
                ),
                Some(request_id),
            )
            .await?;
        self.authorize()?;
        if status.is_success() {
            // Recheck the exact launch after the call before indexing its receipt.
            let registration = self.resolve().await?;
            self.confirm_call(&registration, request_id, slug, &mut value)
                .await?;
        }
        Ok((status, value, request_id))
    }

    pub(super) async fn discover_inspections(
        &self,
    ) -> Result<super::inspection::Available, Failure> {
        self.resolve().await?;
        let (status, payload) = self
            .gateway
            .request(
                Method::POST,
                "/v1/search",
                Some(scene_search(&self.instance)?),
                None,
            )
            .await?;
        self.authorize()?;
        if !status.is_success() {
            return Err(Failure::GatewayUnavailable);
        }
        let hits = payload["hits"]
            .as_array()
            .ok_or(Failure::GatewayUnavailable)?;
        let id = self.instance.instance_id.to_string();
        let prefix = self.slug_prefix();
        let supports = |name: &str| {
            hits.iter().any(|row| {
                let Some(slug) = row["tool_slug"].as_str() else {
                    return false;
                };
                row["instance_id"] == id
                    && row["dcc_type"] == self.instance.dcc_type
                    && row["skill_name"] == "maya-scene"
                    && (slug == self.full_slug(name) || slug.strip_prefix(&prefix) == Some(name))
            })
        };
        Ok(super::inspection::Available::discover(
            &self.instance,
            supports,
        ))
    }

    /// These reads are selected by the composer. They are never callable
    /// through the agent's generic RPC tool surface.
    pub(super) async fn collect_evidence(
        &self,
        tool: &'static str,
        arguments: Value,
    ) -> Result<(Uuid, Value), Failure> {
        if !super::inspection::allowed_tool(&self.instance, tool) {
            return Err(Failure::Unauthorized);
        }
        self.resolve().await?;
        let (status, loaded) = self.load_scene_skill().await?;
        if !status.is_success() || loaded["loaded"] != true {
            return Err(Failure::InstanceUnavailable);
        }
        self.resolve().await?;
        let (status, mut reply, request_id) =
            self.call_with_id(&self.full_slug(tool), arguments).await?;
        if !status.is_success()
            || reply["output"]["success"] != true
            || !reply["output"]["context"].is_object()
        {
            return Err(Failure::InstanceUnavailable);
        }
        Ok((request_id, reply["output"]["context"].take()))
    }

    pub async fn read_scene_summary(
        &self,
        profile: &host_profile::SceneSummaryProfile,
    ) -> Result<Value, Failure> {
        // Turn preparation can await other work after the initial grant check.
        self.resolve().await?;
        let (status, reply) = self.call_scene_info().await?;
        if !status.is_success() || reply["output"]["success"] != true {
            return Err(Failure::InstanceUnavailable);
        }
        project_scene_summary(profile, &reply)
    }

    pub(super) fn handoff_label(&self) -> (String, String) {
        handoff_projection::label(&self.instance, &self.registration)
    }

    pub(super) async fn handoff_snapshot(&self) -> Result<Value, Failure> {
        // Only the sending scope chooses the read. call_scene_info resolves
        // again after loading the skill, then call_with_id verifies the exact
        // launch and full UUID receipt before returning the reply.
        self.resolve().await?;
        let (status, reply) = self.call_scene_info().await?;
        if !status.is_success() {
            return Err(Failure::InstanceUnavailable);
        }
        handoff_projection::snapshot(&self.instance, &reply)
    }
}

fn project_scene_summary(
    profile: &host_profile::SceneSummaryProfile,
    reply: &Value,
) -> Result<Value, Failure> {
    let output = &reply["output"];
    let context = output.get("context").unwrap_or(output);
    let name = match context.get(profile.name_field) {
        Some(Value::Null) if context["hip_has_file"] == false => "Untitled",
        Some(Value::String(path)) => path
            .rsplit(['/', '\\'])
            .next()
            .filter(|value| {
                !value.is_empty() && value.len() <= 512 && !value.chars().any(char::is_control)
            })
            .ok_or(Failure::GatewayUnavailable)?,
        _ => return Err(Failure::GatewayUnavailable),
    };
    let count = context[profile.count_field]
        .as_u64()
        .ok_or(Failure::GatewayUnavailable)?;
    let request_id = reply["request_id"]
        .as_str()
        .ok_or(Failure::GatewayUnavailable)?;
    Ok(json!({
        "name": name, "count": count, "entities": profile.entity_label, "request_id": request_id
    }))
}

async fn check(scope: &Scope, headers: &HeaderMap) -> Result<Value, Failure> {
    if headers.contains_key(header::ORIGIN) {
        return Err(Failure::Unauthorized);
    }
    scope.resolve().await
}

type Reply = Result<(StatusCode, Json<Value>), Failure>;

async fn instances(State(scope): State<Scope>, headers: HeaderMap) -> Reply {
    let row = check(&scope, &headers).await?;
    Ok((
        StatusCode::OK,
        Json(json!({ "instances": [agent_projection::instance(&row)] })),
    ))
}

fn scene_search(instance: &Instance) -> Result<Value, Failure> {
    let profile = host_profile::for_host(&instance.dcc_type).ok_or(Failure::UnsupportedHost)?;
    // Filtering an alphabetic first page after retrieval can hide every
    // scene tool in large catalogs. Narrow the search before Core ranks it.
    Ok(json!({
        "instance_id": instance.instance_id, "dcc_type": instance.dcc_type,
        "query": profile.skill, "limit": 100, "response_format": "json"
    }))
}

async fn skills(State(scope): State<Scope>, headers: HeaderMap) -> Reply {
    check(&scope, &headers).await?;
    let id = scope.instance.instance_id.to_string();
    let (status, payload) = scope
        .gateway
        .request(
            Method::POST,
            "/v1/search",
            Some(scene_search(&scope.instance)?),
            None,
        )
        .await?;
    scope.authorize()?;
    let rows = payload["hits"]
        .as_array()
        .filter(|_| status.is_success())
        .ok_or(Failure::GatewayUnavailable)?;
    let scoped: Vec<_> = rows
        .iter()
        .filter_map(|row| {
            let slug = row["tool_slug"].as_str()?;
            let skill = row["skill_name"].as_str()?;
            (row["instance_id"] == id
                && row["dcc_type"] == scope.instance.dcc_type
                && scope.exact_tool(slug).is_some())
            .then(|| json!({"slug": slug, "skill": skill, "loaded": row["loaded"]}))
        })
        .collect();
    Ok((StatusCode::OK, Json(json!({ "skills": scoped }))))
}

/// The private agent sees only its existing scene grant. Composer-only reports
/// are never advertised as generic tools, even if their backend is now loaded.
async fn scoped_catalog(
    State(scope): State<Scope>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Reply {
    check(&scope, &headers).await?;
    let app = &scope.instance.dcc_type;
    let id = scope.instance.instance_id.to_string();
    if body["instance_id"] != id || body["dcc_type"] != *app {
        return Err(Failure::Unauthorized);
    }
    if body["status"] != "all"
        || body["offset"] != 0
        || !body["limit"]
            .as_u64()
            .is_some_and(|n| (1..=100).contains(&n))
    {
        return Err(Failure::InvalidRequest);
    }
    let profile = host_profile::for_host(app).ok_or(Failure::UnsupportedHost)?;
    let catalog = scope.skill_catalog().await?;
    let rows: Vec<Value> = catalog
        .state(profile.skill)
        .into_iter()
        .map(|state| {
            json!({
                "name": profile.skill, "status": state.key(),
                "loaded": state == super::catalog::State::Loaded,
                "tool_count": 1 + usize::from(profile.scene_objects.is_some())
            })
        })
        .collect();
    let total = rows.len();
    Ok((
        StatusCode::OK,
        Json(json!({
            "instances":[{"instance_id":id, "dcc_type":app,"total":total,"skill_count":total}],
            "offset":0,"total":total,"truncated":false,"skills":rows
        })),
    ))
}

async fn load(State(scope): State<Scope>, headers: HeaderMap, Json(body): Json<Value>) -> Reply {
    check(&scope, &headers).await?;
    let app = &scope.instance.dcc_type;
    let id = scope.instance.instance_id.to_string();
    let skill = host_profile::for_host(app)
        .ok_or(Failure::UnsupportedHost)?
        .skill;
    if body["instance_id"] != id || body["dcc_type"] != *app || body["skill_name"] != skill {
        return Err(Failure::Unauthorized);
    }
    let (status, value) = scope.load_scene_skill().await?;
    Ok((
        status,
        Json(json!({
            "instance_id": id, "dcc_type": app, "skill_name": skill, "loaded": value["loaded"] == true,
            "partial": value["partial"]
        })),
    ))
}

async fn call(State(scope): State<Scope>, headers: HeaderMap, Json(body): Json<Value>) -> Reply {
    check(&scope, &headers).await?;
    let requested = body["tool_slug"].as_str().ok_or(Failure::Unauthorized)?;
    let slug = scope.exact_tool(requested).ok_or(Failure::Unauthorized)?;
    if requested.strip_prefix(&scope.slug_prefix()) == Some(INSPECT_INSTANCE) {
        if !body["arguments"].is_null()
            && !body["arguments"]
                .as_object()
                .is_some_and(serde_json::Map::is_empty)
        {
            return Err(Failure::InvalidRequest);
        }
        // A sidecar may list the diagnostics action without a host-side
        // handler. Inspect the verified process using its real scene tool.
        let (status, value) = scope.call_scene_info().await?;
        return Ok((status, Json(agent_projection::receipt(value))));
    }
    let arguments = body
        .get("arguments")
        .filter(|args| !args.is_null())
        .cloned()
        .unwrap_or_else(|| json!({}));
    let (status, value) = scope.call_exact(&slug, arguments).await?;
    Ok((status, Json(agent_projection::receipt(value))))
}

/// CueMesh Studio reads REST tool output. Recent Core versions wrap the same
/// output in an MCP result envelope while keeping the instance receipt in _meta.
fn project_studio_output(value: &mut Value) -> bool {
    if value["isError"] == true {
        return false;
    }
    if value["output"].is_null() && value["structuredContent"].is_object() {
        value["output"] = value["structuredContent"].clone();
    }
    if let Some(output) = value.get_mut("output").and_then(Value::as_object_mut) {
        if !output.contains_key("success")
            && output.get("status").and_then(Value::as_str) == Some("success")
        {
            output.insert("success".into(), Value::Bool(true));
        }
    }
    if value["request_id"].is_null() && value["output"]["request_id"].is_string() {
        value["request_id"] = value["output"]["request_id"].clone();
    }
    if value["scene_name"].is_null() {
        let scene_name = value
            .pointer("/output/context/scene_file")
            .and_then(Value::as_str)
            .and_then(|path| path.rsplit(['/', '\\']).next())
            .filter(|name| !name.is_empty());
        if let Some(name) = scene_name {
            value["scene_name"] = json!(name);
        }
    }
    value.get("output").unwrap_or(value)["success"] == true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_sidecar_cannot_override_the_host_or_route_a_local_grant_elsewhere() {
        let instance = Instance {
            dcc_type: "blender".into(),
            instance_id: "deadbeef-1111-4111-8111-111111111111".parse().unwrap(),
            pid: 111,
        };
        let mut row = json!({
            "instance_id":instance.instance_id, "instance_short":"deadbeef", "dcc_type":"blender",
            "status":"busy", "stale":false, "host":"127.0.0.1", "pid":222,
            "host_pid":111, "lifecycle":{"host_pid":111},
            "mcp_url":"http://127.0.0.1:6001/mcp", "discovery_mcp_url":"http://[::1]:6002/mcp"
        });
        let resolve = |row: &Value| select_instance(std::slice::from_ref(row), &instance);
        assert!(resolve(&row).is_ok());
        for field in ["mcp_url", "discovery_mcp_url"] {
            for invalid in [
                json!("https://example.invalid/mcp"),
                json!("http://127.0.0.1:6001/mcp?key=ignored"),
                json!("http://user@127.0.0.1/mcp"),
                json!("file:///mcp"),
                json!(false),
            ] {
                let mut changed = row.clone();
                changed[field] = invalid;
                assert_eq!(resolve(&changed), Err(Failure::InstanceUnavailable));
            }
        }
        row["lifecycle"]["host_pid"] = json!(222);
        assert_eq!(resolve(&row), Err(Failure::InstanceUnavailable));
        row["pid"] = json!(111);
        row["lifecycle"]["host_pid"] = Value::Null;
        row["host_pid"] = json!("invalid");
        assert_eq!(resolve(&row), Err(Failure::InstanceUnavailable));
        row["host_pid"] = Value::Null;
        assert!(resolve(&row).is_ok());
        for lifecycle in [
            json!({"role":"per-dcc-sidecar"}),
            json!({"sidecar_pid":111}),
            json!({"host_bound":true}),
        ] {
            row["lifecycle"] = lifecycle;
            assert_eq!(resolve(&row), Err(Failure::InstanceUnavailable));
        }
        row["lifecycle"] = Value::Null;
        row["metadata"] = json!({"dcc_mcp_role":"per-dcc-sidecar"});
        assert_eq!(resolve(&row), Err(Failure::InstanceUnavailable));
    }

    #[test]
    fn changed_discovery_routes_reject_the_current_read() {
        let bound = json!({
            "host": "127.0.0.1",
            "port": 6000,
            "mcp_url": "http://127.0.0.1:6002/mcp",
            "discovery_mcp_url": "http://127.0.0.1:6001/mcp",
            "status": "available"
        });
        for (field, value) in [
            ("discovery_mcp_url", json!("http://127.0.0.1:6009/mcp")),
            ("discovery_mcp_url", json!("")),
            ("discovery_mcp_url", Value::Null),
            ("port", json!(6010)),
        ] {
            let mut changed = bound.clone();
            changed[field] = value;
            assert_eq!(
                verify_registration(&bound, &changed),
                Err(Failure::InstanceUnavailable)
            );
        }

        let mut legacy = bound.clone();
        legacy.as_object_mut().unwrap().remove("discovery_mcp_url");
        assert_eq!(
            verify_registration(&legacy, &bound),
            Err(Failure::InstanceUnavailable)
        );
        let mut busy = legacy.clone();
        busy["status"] = json!("busy");
        busy["scene"] = json!("another-scene");
        assert_eq!(verify_registration(&legacy, &busy), Ok(()));
    }

    #[test]
    fn handoff_reads_only_the_bound_tool_and_requires_a_live_full_uuid_receipt() {
        use std::sync::Mutex;
        use std::time::Duration;

        const ID: &str = "142aeb98-1111-4111-8111-111111111111";
        const OTHER: &str = "142aeb98-2222-4222-8222-222222222222";

        // Isolated Core double. No host, runtime, broker or discovery service.
        #[derive(Default)]
        struct Fixture {
            calls: Mutex<Vec<Value>>,
            wrong_receipt: AtomicBool,
            replace_after_read: AtomicBool,
            replaced: AtomicBool,
            move_after_load: AtomicBool,
            discovery_moved: AtomicBool,
            max_host: AtomicBool,
        }

        let row = || {
            json!({
                "instance_id": ID, "instance_short": "142aeb98", "host_pid": 123, "pid": 999,
                "host": "127.0.0.1", "status": "available", "stale": false, "dcc_type": "maya",
                "port": 6000, "mcp_url": "http://127.0.0.1:6002/mcp",
                "discovery_mcp_url": "http://127.0.0.1:6001/mcp",
                "version": "2022", "scene": "D:/private/Scene.ma", "launch_id": "original"
            })
        };
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(async {
                let fixture = Arc::new(Fixture::default());
                let router = Router::new()
                    .route("/v1/instances", get(move |State(core): State<Arc<Fixture>>| async move {
                        let mut current = row();
                        if core.replaced.load(Ordering::Acquire) {
                            current["launch_id"] = json!("replacement");
                        }
                        if core.discovery_moved.load(Ordering::Acquire) {
                            current["discovery_mcp_url"] = json!("http://127.0.0.1:6009/mcp");
                        }
                        if core.max_host.load(Ordering::Acquire) {
                            current["dcc_type"] = json!("3dsmax");
                        }
                        let mut other = row();
                        other["instance_id"] = json!(OTHER);
                        other["host_pid"] = json!(456);
                        Json(json!({"instances": [other, current]}))
                    }))
                    .route("/v1/load_skill", post(|State(core): State<Arc<Fixture>>, Json(body): Json<Value>| async move {
                        core.calls.lock().unwrap().push(body);
                        if core.move_after_load.swap(false, Ordering::AcqRel) {
                            core.discovery_moved.store(true, Ordering::Release);
                        }
                        Json(json!({"instance_id": ID, "loaded": true}))
                    }))
                    .route("/v1/call", post(|State(core): State<Arc<Fixture>>, Json(body): Json<Value>| async move {
                        core.calls.lock().unwrap().push(body);
                        let receipt = if core.wrong_receipt.load(Ordering::Acquire) { OTHER } else { ID };
                        if core.replace_after_read.load(Ordering::Acquire) {
                            core.replaced.store(true, Ordering::Release);
                        }
                        Json(json!({
                            "_meta": {"dcc": {"instance_id": receipt, "dcc_type": "maya"}},
                            "request_id": "test-read", "structuredContent": {
                                "success": true, "context": {"scene_file": "D:/private/Changed.ma"}
                            }
                        }))
                    }))
                    .with_state(Arc::clone(&fixture));
                let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
                let base = format!("http://{}", listener.local_addr().unwrap());
                let _listener = ScopedListener(tokio::spawn(async move {
                    axum::serve(listener, router).await.unwrap();
                }));
                let scope = Scope {
                    archive: ContextIndex::open_memory().unwrap(),
                    gateway: Gateway {
                        base,
                        client: Client::builder().no_proxy().timeout(Duration::from_secs(5)).build().unwrap(),
                    },
                    instance: Instance { dcc_type: "maya".into(), instance_id: ID.parse().unwrap(), pid: 123 },
                    registration: row(),
                    expiry: Instant::now() + Duration::from_secs(30),
                    revoked: Arc::new(AtomicBool::new(false)),
                };
                assert_eq!(scope.handoff_label(), ("Maya 2022 · PID 123".into(), "Scene.ma · 142aeb98".into()));
                assert!(fixture.calls.lock().unwrap().is_empty());
                let result = scope.handoff_snapshot().await.unwrap();
                assert_eq!(result["name"], "Changed.ma");
                assert_eq!(result.get("count"), Some(&Value::Null));
                assert_eq!(*fixture.calls.lock().unwrap(), [
                    json!({"instance_id": ID, "dcc_type": "maya", "skill_name": "maya-scene", "response_format": "json"}),
                    json!({"tool_slug": format!("maya.{ID}.maya_scene__get_session_info"), "arguments": {}, "response_format": "json"})
                ]);

                fixture.calls.lock().unwrap().clear();
                fixture.move_after_load.store(true, Ordering::Release);
                assert_eq!(scope.handoff_snapshot().await, Err(Failure::InstanceUnavailable));
                // A discovery change during loading must prevent the tool call.
                assert_eq!(fixture.calls.lock().unwrap().len(), 1);
                assert_eq!(fixture.calls.lock().unwrap()[0]["skill_name"], "maya-scene");
                // Turn preparation uses a separate summary path for 3ds Max.
                fixture.max_host.store(true, Ordering::Release);
                let mut max_scope = scope.clone();
                max_scope.instance.dcc_type = "3dsmax".into();
                max_scope.registration["dcc_type"] = json!("3dsmax");
                let profile = host_profile::scene_summary(&max_scope.instance.dcc_type).unwrap();
                assert_eq!(max_scope.read_scene_summary(&profile).await, Err(Failure::InstanceUnavailable));
                assert_eq!(fixture.calls.lock().unwrap().len(), 1);
                fixture.max_host.store(false, Ordering::Release);
                // The original grant is still usable when its exact registration returns.
                fixture.discovery_moved.store(false, Ordering::Release);
                assert!(scope.handoff_snapshot().await.is_ok());
                fixture.wrong_receipt.store(true, Ordering::Release);
                assert_eq!(scope.handoff_snapshot().await, Err(Failure::GatewayUnavailable));
                fixture.wrong_receipt.store(false, Ordering::Release);
                fixture.replace_after_read.store(true, Ordering::Release);
                assert_eq!(scope.handoff_snapshot().await, Err(Failure::InstanceUnavailable));
                fixture.calls.lock().unwrap().clear();
                assert_eq!(scope.handoff_snapshot().await, Err(Failure::InstanceUnavailable));
                scope.revoked.store(true, Ordering::Release);
                assert_eq!(scope.handoff_snapshot().await, Err(Failure::Unauthorized));
                assert!(fixture.calls.lock().unwrap().is_empty());
            });
    }

    #[test]
    fn scene_search_is_narrowed_before_the_gateway_page_limit() {
        for (app, skill) in [
            ("3dsmax", "3dsmax-scene"),
            ("maya", "maya-scene"),
            ("houdini", "houdini-scene"),
            ("unreal", "unreal-level"),
            ("blender", "blender-scene"),
        ] {
            let instance = Instance {
                dcc_type: app.into(),
                instance_id: "deadbeef-1111-4111-8111-111111111111".parse().unwrap(),
                pid: 111,
            };
            let query = scene_search(&instance).unwrap();
            assert_eq!(query["instance_id"], instance.instance_id.to_string());
            assert_eq!(query["dcc_type"], app);
            assert_eq!(query["query"], skill);
        }
    }

    #[test]
    fn projects_core_output_without_replacing_the_instance_receipt() {
        let mut reply = json!({
            "structuredContent": {"success": true, "request_id": "core-request",
                "context": {"objects": ["cube"], "scene_file": "C:/fixtures/Assistant_Scene_A.ma"}},
            "_meta": {"dcc": {"instance_id": "registered-instance"}},
            "isError": false
        });
        assert!(project_studio_output(&mut reply));
        assert_eq!(reply["output"], reply["structuredContent"]);
        assert_eq!(reply["request_id"], "core-request");
        assert_eq!(reply["scene_name"], "Assistant_Scene_A.ma");
        assert_eq!(reply["_meta"]["dcc"]["instance_id"], "registered-instance");
    }

    #[test]
    fn preserves_existing_rest_output_and_rejects_mcp_errors() {
        let mut legacy = json!({"output": {"success": true}, "request_id": "existing-request"});
        assert!(project_studio_output(&mut legacy));
        assert_eq!(legacy["request_id"], "existing-request");
        let mut failed = json!({"structuredContent": {"success": false}, "isError": true});
        assert!(!project_studio_output(&mut failed));
        assert!(failed.get("output").is_none());
    }

    #[test]
    fn projects_the_flat_max_scene_receipt() {
        let mut reply = json!({
            "output": {"status": "success", "scene_name": "Assistant_3dsMax_2022.max", "node_count": 1},
            "request_id": "max-request",
            "_meta": {"dcc": {"instance_id": "registered-max"}}
        });
        assert!(project_studio_output(&mut reply));
        let profile = host_profile::scene_summary("3dsmax").unwrap();
        assert_eq!(
            project_scene_summary(&profile, &reply).unwrap(),
            json!({"name": "Assistant_3dsMax_2022.max", "count": 1, "entities": "scene nodes", "request_id": "max-request"})
        );
        assert_eq!(reply["_meta"]["dcc"]["instance_id"], "registered-max");
        reply["output"]["success"] = Value::Bool(false);
        assert!(!project_studio_output(&mut reply));
    }

    #[test]
    fn registration_and_dispatch_keep_the_full_uuid_when_short_ids_collide() {
        let a = Instance {
            dcc_type: "maya".into(),
            instance_id: "deadbeef-1111-4111-8111-111111111111".parse().unwrap(),
            pid: 111,
        };
        let b = Instance {
            dcc_type: "maya".into(),
            instance_id: "deadbeef-2222-4222-8222-222222222222".parse().unwrap(),
            pid: 222,
        };
        let row = |instance: &Instance| {
            json!({
                "instance_id": instance.instance_id, "instance_short": "deadbeef", "dcc_type": "maya",
                "status": "available", "stale": false, "host": "127.0.0.1", "host_pid": instance.pid,
            })
        };
        let rows = [row(&b), row(&a)];
        let registration = select_instance(&rows, &a).unwrap();
        assert_eq!(registration["host_pid"], 111);
        assert!(matches!(
            select_instance(&[row(&b)], &a),
            Err(Failure::InstanceUnavailable)
        ));
        let scope = Scope {
            archive: ContextIndex::open_memory().unwrap(),
            gateway: Gateway {
                client: Client::new(),
                base: String::new(),
            },
            instance: a,
            registration,
            expiry: Instant::now(),
            revoked: Arc::new(AtomicBool::new(false)),
        };
        assert_eq!(
            scope
                .exact_tool("maya.deadbeef.maya_scene__list_objects")
                .unwrap(),
            "maya.deadbeef-1111-4111-8111-111111111111.maya_scene__list_objects"
        );
        assert!(scope
            .exact_tool("maya.deadbeef.maya_scene__create")
            .is_none());
        assert!(scope
            .exact_tool("maya.deadbeef-2222-4222-8222-222222222222.maya_scene__list_objects")
            .is_none());
    }

    #[test]
    fn maya_bound_inspection_survives_legacy_and_published_diagnostics_gateways() {
        use std::sync::Mutex;
        use std::time::Duration;

        const ID: &str = "142aeb98-1111-4111-8111-111111111111";
        const OTHER: &str = "142aeb98-2222-4222-8222-222222222222";

        #[derive(Default)]
        struct Fixture {
            calls: Mutex<Vec<Value>>,
            publish_diagnostics: AtomicBool,
            ambiguous: AtomicBool,
            stale: AtomicBool,
            wrong_receipt: AtomicBool,
            replace_after_call: AtomicBool,
            replaced: AtomicBool,
        }

        let row = || {
            json!({
                "instance_id": ID, "instance_short": "142aeb98", "host_pid": 123,
                "host": "127.0.0.1", "status": "available", "stale": false, "dcc_type": "maya",
                "port": 6000, "mcp_url": "http://127.0.0.1:6002/mcp",
                "discovery_mcp_url": "http://127.0.0.1:6001/mcp",
                "launch_id": "original"
            })
        };
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(async {
                let fixture = Arc::new(Fixture::default());
                let call_fixture = Arc::clone(&fixture);
                let core = Arc::clone(&fixture);
                let upstream = Router::new()
                    .route("/v1/instances", get(move || {
                        let core = Arc::clone(&core);
                        async move {
                            let mut current = row();
                            if core.stale.load(Ordering::Acquire) {
                                current["stale"] = json!(true);
                            }
                            if core.replaced.load(Ordering::Acquire) {
                                current["launch_id"] = json!("replacement");
                            }
                            let mut other = row();
                            other["instance_id"] = json!(OTHER);
                            other["host_pid"] = json!(456);
                            let rows = if core.ambiguous.load(Ordering::Acquire) {
                                json!([current.clone(), other, current])
                            } else {
                                json!([other, current])
                            };
                            Json(json!({"instances": rows}))
                        }
                    }))
                    .route("/v1/load_skill", post(|Json(body): Json<Value>| async move {
                        assert_eq!(body["instance_id"], ID);
                        assert_eq!(body["skill_name"], "maya-scene");
                        Json(json!({"instance_id": ID, "loaded": true}))
                    }))
                    .route("/v1/call", post(move |Json(body): Json<Value>| {
                        let core = Arc::clone(&call_fixture);
                        async move {
                        core.calls.lock().unwrap().push(body.clone());
                        let slug = body["tool_slug"].as_str().unwrap_or_default();
                        if slug.ends_with(INSPECT_INSTANCE) {
                            if !core.publish_diagnostics.load(Ordering::Acquire) {
                                return (
                                    StatusCode::NOT_FOUND,
                                    Json(json!({"error": "unknown-slug", "code": "unknown-slug"})),
                                );
                            }
                            // A published catalog entry does not guarantee a host handler.
                            return (
                                StatusCode::OK,
                                Json(json!({"error": "no-source-file", "code": "no-source-file"})),
                            );
                        }
                        assert!(matches!(
                            slug,
                            "maya.142aeb98-1111-4111-8111-111111111111.maya_scene__get_session_info"
                                | "maya.142aeb98-1111-4111-8111-111111111111.maya_scene__list_objects"
                        ));
                        assert_eq!(body["arguments"], json!({}));
                        let receipt = if core.wrong_receipt.load(Ordering::Acquire) {
                            OTHER
                        } else {
                            ID
                        };
                        if core.replace_after_call.load(Ordering::Acquire) {
                            core.replaced.store(true, Ordering::Release);
                        }
                        (
                            StatusCode::OK,
                            Json(json!({
                                "_meta": {"dcc": {"instance_id": receipt, "dcc_type": "maya", "host_pid": 123}},
                                "request_id": "turn-read",
                                "structuredContent": {
                                    "success": true,
                                    "context": {"scene_file": "D:/private/Scene.ma", "object_count": 3}
                                }
                            })),
                        )
                        }
                    }))
                    .layer(DefaultBodyLimit::max(16 * 1024));
                let upstream_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
                let upstream_base = format!("http://{}", upstream_listener.local_addr().unwrap());
                let _upstream_server = ScopedListener(tokio::spawn(async move {
                    axum::serve(upstream_listener, upstream).await.unwrap();
                }));
                let revoked = Arc::new(AtomicBool::new(false));
                let scope = Scope {
                    archive: ContextIndex::open_memory().unwrap(),
                    gateway: Gateway {
                        base: upstream_base,
                        client: Client::builder().no_proxy().timeout(Duration::from_secs(5)).build().unwrap(),
                    },
                    instance: Instance { dcc_type: "maya".into(), instance_id: ID.parse().unwrap(), pid: 123 },
                    registration: row(),
                    expiry: Instant::now() + Duration::from_secs(30),
                    revoked: Arc::clone(&revoked),
                };
                let (base, _listener) = scope.listen().await.unwrap();
                let client = Client::builder().no_proxy().timeout(Duration::from_secs(5)).build().unwrap();
                let inspect = format!("maya.142aeb98.{INSPECT_INSTANCE}");
                let scene = "maya.142aeb98.maya_scene__list_objects";

                for publish in [false, true] {
                    fixture.publish_diagnostics.store(publish, Ordering::Release);
                    fixture.calls.lock().unwrap().clear();
                    // Greeting turn: CueMesh's diagnostics probe must never break the turn.
                    let response: Value = client
                        .post(format!("{base}/v1/call"))
                        .json(&json!({"tool_slug": inspect, "arguments": {}}))
                        .send().await.unwrap().json().await.unwrap();
                    assert_eq!(response["_meta"]["dcc"]["instance_id"], ID);
                    assert_eq!(response["request_id"], "turn-read");
                    assert_eq!(response["output"]["context"]["object_count"], 3);
                    // Read-only scene query: exact full-UUID dispatch and verified receipt.
                    let response: Value = client
                        .post(format!("{base}/v1/call"))
                        .json(&json!({"tool_slug": scene, "arguments": {}}))
                        .send().await.unwrap().json().await.unwrap();
                    assert_eq!(response["_meta"]["dcc"]["instance_id"], ID);
                    assert_eq!(response["output"]["context"]["object_count"], 3);
                    assert_eq!(*fixture.calls.lock().unwrap(), [
                        json!({"tool_slug": format!("maya.{ID}.maya_scene__get_session_info"),
                            "arguments": {}, "response_format": "json"}),
                        json!({"tool_slug": format!("maya.{ID}.maya_scene__list_objects"),
                            "arguments": {}, "response_format": "json"})
                    ]);
                    fixture.calls.lock().unwrap().clear();
                }
                // Scoped listener rejects Origin headers, unbound routes, wrong instances, and extra arguments.
                let ok = client
                    .get(format!("{base}/v1/instances"))
                    .send().await.unwrap();
                assert_eq!(ok.status(), StatusCode::OK);
                let listed: Value = ok.json().await.unwrap();
                assert_eq!(listed["instances"].as_array().unwrap().len(), 1);
                assert_eq!(listed["instances"][0]["instance_id"], ID);
                let rejected = client
                    .get(format!("{base}/v1/instances"))
                    .header(header::ORIGIN, "http://example.invalid")
                    .send().await.unwrap().status();
                assert_eq!(rejected, StatusCode::UNAUTHORIZED);
                for (tool, args) in [
                    ("maya.142aeb98.maya_scene__create", json!({})),
                    (format!("maya.{OTHER}.maya_scene__list_objects").as_str(), json!({})),
                    (inspect.as_str(), json!({"script": "private"})),
                ] {
                    let response = client.post(format!("{base}/v1/call"))
                        .json(&json!({"tool_slug": tool, "arguments": args}))
                        .send().await.unwrap();
                    assert!(
                        matches!(response.status(), StatusCode::UNAUTHORIZED | StatusCode::BAD_REQUEST),
                        "{tool} returned {}",
                        response.status()
                    );
                }
                assert!(fixture.calls.lock().unwrap().is_empty());
                // Ambiguous, stale, wrong-receipt and replaced launches are rejected.
                fixture.ambiguous.store(true, Ordering::Release);
                assert_eq!(
                    client.post(format!("{base}/v1/call"))
                        .json(&json!({"tool_slug": inspect, "arguments": {}}))
                        .send().await.unwrap().status(),
                    StatusCode::CONFLICT
                );
                fixture.ambiguous.store(false, Ordering::Release);
                fixture.stale.store(true, Ordering::Release);
                assert_eq!(
                    client.post(format!("{base}/v1/call"))
                        .json(&json!({"tool_slug": inspect, "arguments": {}}))
                        .send().await.unwrap().status(),
                    StatusCode::CONFLICT
                );
                fixture.stale.store(false, Ordering::Release);
                fixture.wrong_receipt.store(true, Ordering::Release);
                assert_eq!(
                    client.post(format!("{base}/v1/call"))
                        .json(&json!({"tool_slug": inspect, "arguments": {}}))
                        .send().await.unwrap().status(),
                    StatusCode::SERVICE_UNAVAILABLE
                );
                fixture.wrong_receipt.store(false, Ordering::Release);
                fixture.replaced.store(false, Ordering::Release);
                fixture.replace_after_call.store(true, Ordering::Release);
                assert_eq!(
                    client.post(format!("{base}/v1/call"))
                        .json(&json!({"tool_slug": inspect, "arguments": {}}))
                        .send().await.unwrap().status(),
                    StatusCode::CONFLICT
                );
                // Hang-up: revoking the scope rejects subsequent requests without touching upstream.
                fixture.replace_after_call.store(false, Ordering::Release);
                fixture.replaced.store(false, Ordering::Release);
                fixture.calls.lock().unwrap().clear();
                revoked.store(true, Ordering::Release);
                assert_eq!(
                    client.get(format!("{base}/v1/instances"))
                        .send().await.unwrap().status(),
                    StatusCode::UNAUTHORIZED
                );
                assert_eq!(
                    client.post(format!("{base}/v1/call"))
                        .json(&json!({"tool_slug": inspect, "arguments": {}}))
                        .send().await.unwrap().status(),
                    StatusCode::UNAUTHORIZED
                );
                assert!(fixture.calls.lock().unwrap().is_empty());
            });
    }
}
