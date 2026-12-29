//! Workbench links never expose a tool slug, skill loader or target selector to the page.
use super::{
    files::{BoundFile, LocalPath},
    Failure, Frame, Grant,
};
use serde_json::{json, Value};
use std::{sync::Arc, time::Duration};
use uuid::Uuid;

const INFO: &str = "maya_scene__get_session_info";
const LIST: &str = "maya_scene__list_objects";
const SET: &str = "maya_scene__set_selection";
const GET: &str = "maya_scene__get_selection";

enum Call<'a> {
    Session,
    Transforms,
    Select(&'a str, Option<&'a LocalPath>),
    Selection,
}

impl Call<'_> {
    fn tool(&self) -> (&'static str, Value) {
        match self {
            Self::Session => (INFO, json!({})),
            Self::Transforms => (LIST, json!({"object_type":"transform"})),
            Self::Select(name, Some(scene)) => (
                SET,
                json!({"objects":[name], "expected_scene_file":scene.text()}),
            ),
            Self::Select(name, None) => (SET, json!({"objects":[name]})),
            Self::Selection => (GET, json!({})),
        }
    }
}

fn same_tool(hit: &Value, id: Uuid, tool: &str) -> bool {
    let full = format!("maya.{id}.{tool}");
    let short = format!("maya.{}.{tool}", &id.simple().to_string()[..8]);
    hit["backend_tool"] == tool
        && hit["instance_id"] == json!(id)
        && hit["dcc_type"] == "maya"
        && hit["skill_name"] == "maya-scene"
        && (hit["tool_slug"] == full || hit["tool_slug"] == short)
        && hit["loaded"] == true
}

fn available(hits: &[Value], id: Uuid, tool: &str) -> bool {
    let mut found = hits.iter().filter(|hit| hit["backend_tool"] == tool);
    let Some(hit) = found.next() else {
        return false;
    };
    found.next().is_none()
        && same_tool(hit, id, tool)
        && hit["callable"] == true
        && hit["kind"] != "skill_candidate"
        && hit.get("requires_load_skill").is_none_or(|v| v == false)
}

fn scene_guard(description: &Value, id: Uuid) -> Result<bool, Failure> {
    let record = &description["record"];
    let tool = &description["tool"];
    let schema = &tool["inputSchema"];
    if !same_tool(record, id, SET)
        || record["has_schema"] != true
        || tool["name"] != SET
        || schema["type"] != "object"
        || schema["properties"]["objects"]["type"] != "array"
        || schema["properties"]["objects"]["items"]["type"] != "string"
    {
        return Err(Failure::SkillUnavailable);
    }
    match schema["properties"].get("expected_scene_file") {
        None => Ok(false),
        Some(field) if field["type"] == "string" => Ok(true),
        Some(_) => Err(Failure::SkillUnavailable),
    }
}

fn guarded_target<'a>(
    receipt: &'a Value,
    name: &str,
    scene: &LocalPath,
) -> Result<&'a str, Failure> {
    let path = receipt["scene_file"].as_str().ok_or(Failure::Conflict)?;
    let dag = receipt["selection"][0].as_str().ok_or(Failure::Conflict)?;
    if receipt["count"] != 1
        || receipt["selection"].as_array().map(Vec::len) != Some(1)
        || !scene.matches(&LocalPath::scene(path)?)
        || !dag.starts_with('|')
        || !super::links::literal_node(dag)
        || (dag != name && dag.rsplit('|').next() != Some(name))
    {
        return Err(Failure::Conflict);
    }
    Ok(dag)
}

fn context(
    mut reply: Value,
    id: Uuid,
    pid: u32,
    tool: &str,
    request_id: &str,
    requires_proof: bool,
) -> Result<Value, Failure> {
    let meta = &reply["_meta"]["dcc"];
    // A sidecar can return MCP structured content or the Gateway's REST
    // envelope. Never mix a request ID, result or proof from different bodies.
    let key = match (reply.get("structuredContent"), reply.get("output")) {
        (Some(result), None)
            if reply["isError"] == false
                && result["request_id"] == request_id
                && reply.get("request_id").is_none_or(|v| v == request_id) =>
        {
            "structuredContent"
        }
        (None, Some(result))
            if reply["slug"] == tool
                && reply["request_id"] == request_id
                && result.get("request_id").is_none_or(|v| v == request_id)
                && reply.get("isError").is_none_or(|v| v == false)
                && (tool != SET || reply["validation_skipped"] == false) =>
        {
            "output"
        }
        _ => return Err(Failure::GatewayUnavailable),
    };
    let body = &reply[key];
    if meta["instance_id"] != json!(id)
        || meta["dcc_type"] != "maya"
        || meta.get("host_pid").is_some_and(|host| host != pid)
        || meta.get("backend_tool").is_some_and(|name| name != tool)
        || request_id.is_empty()
        || body["success"] != true
        || !body["error"].is_null()
        || !body["context"].is_object()
    {
        return Err(Failure::GatewayUnavailable);
    }
    // Core puts effect verification beside context. An echo of the input
    // or a successful dispatch is insufficient evidence of a selection.
    let proof = &body["postcondition"];
    if requires_proof && (proof["verified"] != true || proof["method"] != "selection_readback") {
        return Err(Failure::Conflict);
    }
    Ok(reply[key]["context"].take())
}

fn unique_transform(list: &Value, name: &str, total: Option<u64>) -> bool {
    let Some(objects) = list["objects"].as_array() else {
        return false;
    };
    // Even a partial DAG in another row can make a leaf name ambiguous.
    let leaf = name.rsplit('|').next();
    let mut matches = objects
        .iter()
        .filter_map(Value::as_str)
        .filter(|s| s.rsplit('|').next() == leaf);
    list["count"] == objects.len()
        && list.get("truncated").is_none_or(|v| v == false)
        && total.is_none_or(|n| n == objects.len() as u64)
        && objects.iter().all(Value::is_string)
        && matches.next() == Some(name)
        && matches.next().is_none()
}

pub(super) struct Maya<'a> {
    frame: &'a Frame,
    grant: &'a Arc<Grant>,
    client: reqwest::Client,
}

impl<'a> Maya<'a> {
    pub(super) fn bound(frame: &'a Frame, grant: &'a Arc<Grant>) -> Result<Self, Failure> {
        frame.check(grant)?;
        if grant.scope.instance.dcc_type != "maya" {
            return Err(Failure::UnsupportedHost);
        }
        // Keep the grant's Gateway address, with transport retries disabled even
        // for an apparent protocol failure during the one permitted write.
        let client = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .retry(reqwest::retry::never())
            .timeout(Duration::from_secs(3))
            .build()
            .map_err(|_| Failure::GatewayUnavailable)?;
        Ok(Self {
            frame,
            grant,
            client,
        })
    }

    async fn post(&self, call: Option<Call<'_>>) -> Result<Value, Failure> {
        let requires_proof = matches!(&call, Some(Call::Select(_, Some(_))));
        let scope = &self.grant.scope;
        let instance = &scope.instance;
        let id = instance.instance_id;
        let (endpoint, body, tool) = match call {
            None => (
                "search",
                json!({
                    "instance_id":id, "dcc_type":"maya", "query":"maya-scene", "limit":100,
                    "response_format":"json"
                }),
                None,
            ),
            Some(call) => {
                let (tool, arguments) = call.tool();
                (
                    "call",
                    json!({
                        "tool_slug":format!("maya.{id}.{tool}"), "arguments":arguments,
                        "response_format":"json"
                    }),
                    Some(tool),
                )
            }
        };
        let (reply, request_id) = self.request(endpoint, body).await?;
        match tool {
            Some(tool) => context(reply, id, instance.pid, tool, &request_id, requires_proof),
            None => Ok(reply),
        }
    }

    async fn request(
        &self,
        endpoint: &'static str,
        body: Value,
    ) -> Result<(Value, String), Failure> {
        let scope = &self.grant.scope;
        let request_id = Uuid::new_v4().to_string();
        let request = self
            .client
            .post(format!("{}/v1/{endpoint}", scope.gateway.base))
            .header("x-request-id", &request_id)
            .json(&body);
        self.frame.validate().await?;
        if self.grant.dictation.busy() {
            return Err(Failure::Conflict);
        }
        let reply = async {
            let response = request
                .send()
                .await
                .map_err(|_| Failure::GatewayUnavailable)?;
            if response.status() != reqwest::StatusCode::OK
                || response
                    .headers()
                    .get_all("x-request-id")
                    .iter()
                    .any(|echo| echo.as_bytes() != request_id.as_bytes())
            {
                return Err(Failure::GatewayUnavailable);
            }
            response
                .json::<Value>()
                .await
                .map_err(|_| Failure::GatewayUnavailable)
        }
        .await;
        self.frame.validate().await?;
        Ok((reply?, request_id))
    }

    pub(super) async fn require_tools(&self, selection: bool) -> Result<(), Failure> {
        let result = self.post(None).await?;
        let hits = result["hits"].as_array().ok_or(Failure::SkillUnavailable)?;
        let needs: &[&str] = if selection {
            &[INFO, LIST, SET, GET]
        } else {
            &[INFO]
        };
        if !needs
            .iter()
            .all(|name| available(hits, self.grant.scope.instance.instance_id, name))
        {
            return Err(Failure::SkillUnavailable);
        }
        Ok(())
    }

    async fn session(&self) -> Result<(LocalPath, Option<u64>), Failure> {
        let info = self.post(Some(Call::Session)).await?;
        let scene = LocalPath::scene(info["scene_file"].as_str().ok_or(Failure::Conflict)?)?;
        let count = info
            .get("object_count")
            .map(|n| n.as_u64().ok_or(Failure::Conflict))
            .transpose()?;
        Ok((scene, count))
    }

    pub(super) async fn scene_file(
        &self,
        path: LocalPath,
    ) -> Result<(BoundFile, Option<u64>), Failure> {
        let (actual, total) = self.session().await?;
        let file = tokio::task::spawn_blocking(move || BoundFile::scene(&path, actual))
            .await
            .map_err(|_| Failure::Unavailable)??;
        Ok((file, total))
    }

    pub(super) async fn select(&self, scene: LocalPath, name: &str) -> Result<(), Failure> {
        self.require_tools(true).await?;
        // Discover support before writing. A timeout or an invalid schema is
        // never grounds for retrying the operation without the scene guard.
        let id = self.grant.scope.instance.instance_id;
        let (description, _) = self
            .request(
                "describe",
                json!({
                    "tool_slug":format!("maya.{id}.{SET}"), "response_format":"json",
                    "include_schema":true
                }),
            )
            .await?;
        let guarded = scene_guard(&description, id)?;
        let (file, total) = self.scene_file(scene).await?;
        let list = self.post(Some(Call::Transforms)).await?;
        if !unique_transform(&list, name, total) {
            return Err(Failure::Conflict);
        }
        // A scene change in the same running editor need not change its registration.
        let (before, count) = self.session().await?;
        if count != total {
            return Err(Failure::Conflict);
        }
        let file = file.recheck(before.clone()).await?;
        let set = self
            .post(Some(Call::Select(name, guarded.then_some(&before))))
            .await?;
        let selected = if guarded {
            guarded_target(&set, name, &before)?
        } else {
            if set["selection"] != json!([name]) {
                return Err(Failure::Conflict);
            }
            name
        };
        // Legacy setters only echo their input. Always verify the live selection.
        let read = self.post(Some(Call::Selection)).await?;
        if read["count"] != 1
            || (read["selection"] != json!([name]) && read["selection"] != json!([selected]))
        {
            return Err(Failure::Conflict);
        }
        file.recheck(self.session().await?.0).await.map(drop)
    }
}
