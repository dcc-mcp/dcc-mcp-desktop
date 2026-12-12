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
use reqwest::{Client, Method};
use serde_json::{json, Value};
use tokio::{net::TcpListener, task::JoinHandle};

use super::{host_profile, loopback_host, secret, Failure, Instance};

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
    ) -> Result<(StatusCode, Value), Failure> {
        let mut request = self
            .client
            .request(method, format!("{}{path}", self.base))
            .header(header::ACCEPT, "application/json");
        if let Some(body) = body {
            request = request.json(&body);
        }
        let response = request
            .send()
            .await
            .map_err(|_| Failure::GatewayUnavailable)?;
        let status = response.status();
        let payload = response
            .json()
            .await
            .map_err(|_| Failure::GatewayUnavailable)?;
        Ok((status, payload))
    }

    pub async fn resolve(&self, instance: &Instance) -> Result<Value, Failure> {
        let (status, payload) = self.request(Method::GET, "/v1/instances", None).await?;
        let rows = payload["instances"]
            .as_array()
            .filter(|_| status.is_success())
            .ok_or(Failure::GatewayUnavailable)?;
        select_instance(rows, instance)
    }
}

fn select_instance(rows: &[Value], instance: &Instance) -> Result<Value, Failure> {
    let id = instance.instance_id.to_string();
    let mut matches = rows.iter().filter(|row| row["instance_id"] == id);
    let row = matches.next().ok_or(Failure::InstanceUnavailable)?;
    let host = row["host"].as_str().unwrap_or_default();
    let pid = row["host_pid"]
        .as_u64()
        .or_else(|| row.pointer("/lifecycle/host_pid")?.as_u64())
        .or_else(|| row["pid"].as_u64());
    if matches.next().is_some()
        || row["dcc_type"] != instance.dcc_type
        || row["stale"] != false
        || !matches!(row["status"].as_str(), Some("available" | "busy"))
        || !loopback_host(host)
        || pid != Some(u64::from(instance.pid))
    {
        return Err(Failure::InstanceUnavailable);
    }
    let short = instance.instance_id.simple().to_string()[..8].to_owned();
    if row["instance_short"] != short {
        return Err(Failure::GatewayUnavailable);
    }
    Ok(row.clone())
}

#[derive(Clone)]
pub(super) struct Scope {
    pub gateway: Gateway,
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
        // Core keeps the UUID for the lifetime of one registration. Compare its
        // launch and endpoint fields when present to also reject replaced rows.
        for field in [
            "host",
            "pid",
            "host_pid",
            "launch_id",
            "started_at",
            "mcp_url",
        ] {
            if current[field] != self.registration[field] {
                return Err(Failure::InstanceUnavailable);
            }
        }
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
        self.authorize()?;
        let (status, mut value) = self
            .gateway
            .request(
                Method::POST,
                "/v1/call",
                Some(
                    json!({ "tool_slug": slug, "arguments": arguments, "response_format": "json" }),
                ),
            )
            .await?;
        if status.is_success()
            && value.pointer("/_meta/dcc/instance_id") != Some(&json!(self.instance.instance_id))
        {
            return Err(Failure::GatewayUnavailable);
        }
        self.authorize()?;
        if status.is_success() && project_studio_output(&mut value) {
            crate::startup_diagnostic(&format!(
                "assistant tool receipt: pid={} instance={} tool={slug}",
                self.instance.pid, self.instance.instance_id
            ));
        }
        Ok((status, value))
    }

    pub async fn read_scene_summary(
        &self,
        profile: &host_profile::SceneSummaryProfile,
    ) -> Result<Value, Failure> {
        let (status, reply) = self.call_scene_info().await?;
        if !status.is_success() || reply["output"]["success"] != true {
            return Err(Failure::InstanceUnavailable);
        }
        project_scene_summary(profile, &reply)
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
    Ok((StatusCode::OK, Json(json!({ "instances": [row] }))))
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
    Ok((status, Json(value)))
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
        return Ok((status, Json(value)));
    }
    let arguments = body
        .get("arguments")
        .filter(|args| !args.is_null())
        .cloned()
        .unwrap_or_else(|| json!({}));
    let (status, value) = scope.call_exact(&slug, arguments).await?;
    Ok((status, Json(value)))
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
}
