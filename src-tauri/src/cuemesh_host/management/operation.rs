//! Closed set of desktop operations. No IPC value can choose a URL, method,
//! request extension, account, authentication header or run recipient.

use super::{DENIED, INVALID, LEAD};
use axum::{body::Body, http::Request};
use serde::Deserialize;
use serde_json::{Map, Value};

const ITEMS: &str = "/api/v1/library/items";
const PROJECTS: &str = "/api/v1/personal/voxy-lead/projects";
const PERSONAL: &str = "/api/v1/personal/voxy-lead/runs";
const SESSION: &str = "/api/v1/sessions/personal_voxy-lead/runs";
const SCOPE: [&str; 4] = ["project", "project_id", "session_id", "agent_id"];
const MAX_URI: usize = 8192;
const MAX_TURN: usize = 512 * 1024;
const MAX_REGISTRATION: usize = 64 * 1024;

type Result<T> = std::result::Result<T, &'static str>;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Invocation {
    pub origin: String,
    pub instance_id: Option<String>,
    pub request: Value,
}

pub(super) enum Operation {
    Inspect,
    Send(Box<Request<Body>>),
}

fn object<'a>(value: &'a Value, keys: &[&str]) -> Result<&'a Map<String, Value>> {
    let map = value.as_object().ok_or(INVALID)?;
    if map.keys().any(|k| !keys.contains(&k.as_str())) {
        return Err(INVALID);
    }
    Ok(map)
}

fn text(value: &Value, max: usize) -> Result<&str> {
    value
        .as_str()
        .filter(|s| {
            !s.is_empty() && s.trim() == *s && s.len() <= max && !s.chars().any(char::is_control)
        })
        .ok_or(INVALID)
}

fn identifier(value: &Value) -> Result<&str> {
    let s = text(value, 128)?;
    if matches!(s, "." | "..")
        || !s
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.' | b':'))
    {
        return Err(INVALID);
    }
    Ok(s)
}

fn page(request: &Value, params: &mut Vec<(&'static str, String)>) -> Result<()> {
    for (name, default, min, max) in [("limit", 50, 1, 100), ("offset", 0, 0, i32::MAX as u64)] {
        let value = match request.get(name) {
            None => default,
            Some(value) => value
                .as_u64()
                .filter(|n| (min..=max).contains(n))
                .ok_or(INVALID)?,
        };
        params.push((name, value.to_string()));
    }
    Ok(())
}

fn get(path: &str, params: &[(&str, String)]) -> Result<Operation> {
    let mut uri = path.to_owned();
    for (index, (key, value)) in params.iter().enumerate() {
        uri.push(if index == 0 { '?' } else { '&' });
        uri.push_str(key);
        uri.push('=');
        for byte in value.bytes() {
            if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
                uri.push(byte as char);
            } else {
                const HEX: &[u8] = b"0123456789ABCDEF";
                uri.push('%');
                uri.push(HEX[(byte >> 4) as usize] as char);
                uri.push(HEX[(byte & 15) as usize] as char);
            }
        }
        if uri.len() > MAX_URI {
            return Err(INVALID);
        }
    }
    let request = Request::get(uri).body(Body::empty()).map_err(|_| INVALID)?;
    Ok(Operation::Send(Box::new(request)))
}

fn post(path: &'static str, body: &Value, limit: usize, key: Option<&str>) -> Result<Operation> {
    let bytes = serde_json::to_vec(body).map_err(|_| INVALID)?;
    if bytes.len() > limit {
        return Err(INVALID);
    }
    let mut builder = Request::post(path).header("content-type", "application/json");
    if let Some(key) = key {
        builder = builder.header("idempotency-key", key);
    }
    Ok(Operation::Send(Box::new(
        builder.body(Body::from(bytes)).map_err(|_| INVALID)?,
    )))
}

fn kind(value: &Value, filter: bool) -> Result<()> {
    match value.as_str() {
        Some("all") if filter => Ok(()),
        Some(
            "space" | "image" | "video" | "audio" | "document" | "model3d" | "archive" | "code",
        ) => Ok(()),
        _ => Err(INVALID),
    }
}

fn library_read(request: &Value, detail: bool) -> Result<Operation> {
    let mut allowed = vec!["op"];
    allowed.extend(SCOPE);
    let mut params = Vec::new();
    for key in SCOPE {
        if let Some(value) = request.get(key) {
            let s = if key == "project" {
                text(value, 1024)?
            } else {
                identifier(value)?
            };
            params.push((key, s.to_owned()));
        }
    }
    if detail {
        allowed.push("itemId");
        object(request, &allowed)?;
        let id = text(&request["itemId"], 160)?;
        let hash = |s: &str| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit());
        let output = id.strip_prefix("o_").is_some_and(hash);
        let artifact = id
            .strip_prefix("a_")
            .and_then(|s| s.split_once('_'))
            .is_some_and(|(key, suffix)| {
                hash(key)
                    && !suffix.is_empty()
                    && suffix
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
            });
        if !output && !artifact {
            return Err(INVALID);
        }
        // The private detail route admits only the opaque ID. The trusted
        // host checks every requested scope field before returning any item.
        return get(&format!("{ITEMS}/{id}"), &[]);
    }
    allowed.extend(["q", "kind", "limit", "offset"]);
    object(request, &allowed)?;
    if let Some(q) = request.get("q") {
        params.push(("q", text(q, 512)?.to_owned()));
    }
    if let Some(k) = request.get("kind") {
        kind(k, true)?;
        params.push(("kind", text(k, 16)?.to_owned()));
    }
    page(request, &mut params)?;
    get(ITEMS, &params)
}

fn register(body: &Value) -> Result<Operation> {
    object(
        body,
        &["session_id", "agent_id", "run_id", "project", "outputs"],
    )?;
    for field in ["session_id", "agent_id", "run_id"] {
        identifier(&body[field])?;
    }
    if let Some(project) = body.get("project") {
        text(project, 1024)?;
    }
    let claims = body["outputs"]
        .as_array()
        .filter(|rows| (1..=64).contains(&rows.len()))
        .ok_or(INVALID)?;
    for claim in claims {
        object(claim, &["kind", "path"])?;
        kind(&claim["kind"], false)?;
        let path = text(&claim["path"], 512)?;
        if path.contains(['\\', '?', '#', '%'])
            || path.split('/').any(|part| part == "." || part == "..")
            || (path.starts_with('/') && !path.starts_with("/artifacts/"))
            || (path.contains(':')
                && !(path.starts_with("artifact://") && claim["kind"] == "space"))
        {
            return Err(INVALID);
        }
    }
    post(ITEMS, body, MAX_REGISTRATION, None)
}

fn direct(request: &Value, personal: bool) -> Result<Operation> {
    object(request, &["op", "idempotencyKey", "body"])?;
    let key = identifier(&request["idempotencyKey"])?;
    let body = &request["body"];
    let target = if personal {
        object(body, &["content", "source", "lane", "context", "options"])?;
        if body["source"] != "desktop" || body["lane"] != "serial" {
            return Err(DENIED);
        }
        PERSONAL
    } else {
        object(body, &["content", "context", "options"])?;
        SESSION
    };
    if body["content"]
        .as_str()
        .is_none_or(|s| s.trim().is_empty() || s.len() > MAX_TURN || s.contains('\0'))
    {
        return Err(INVALID);
    }
    let context = &body["context"];
    object(context, &["kind", "app", "origin_source", "attrs"])?;
    object(&context["attrs"], &["input_modality"])?;
    if context["kind"] != "other"
        || context["app"] != "desktop"
        || context.get("origin_source").is_some_and(|s| s != "desktop")
        || context["attrs"]["input_modality"] != "text"
    {
        return Err(DENIED);
    }
    if let Some(options) = body.get("options") {
        object(options, &["permission_mode", "model", "effort", "tier"])?;
        for field in ["model", "effort", "tier"] {
            if let Some(value) = options.get(field) {
                text(value, 256)?;
            }
        }
        if let Some(mode) = options.get("permission_mode") {
            if !matches!(
                mode.as_str(),
                Some(
                    "read-only"
                        | "plan"
                        | "workspace-write"
                        | "default"
                        | "approval"
                        | "acceptEdits"
                )
            ) {
                return Err(DENIED);
            }
        }
    }
    post(target, body, MAX_TURN, Some(key))
}

impl Invocation {
    pub(super) fn verify_response(&self, mut reply: super::Reply) -> Result<super::Reply> {
        if !(200..300).contains(&reply.status) {
            return Ok(reply);
        }
        let matches_scope = |row: &Value| {
            row["account_id"] == "default"
                && SCOPE.into_iter().all(|key| {
                    self.request
                        .get(key)
                        .is_none_or(|v| row.get(key) == Some(v))
                })
        };
        match self.request["op"].as_str() {
            Some("accountMe") => {
                if reply.body["account_id"] != "default"
                    || reply.body["subject_id"] != cuemesh_core::platform::LOCAL_OWNER_SUBJECT
                    || reply.body["auth_method"] != "static_token"
                {
                    return Err(DENIED);
                }
            }
            Some("getItem") => {
                let item = &reply.body["item"];
                if item["id"] != self.request["itemId"] || !matches_scope(item) {
                    reply.status = 404;
                    reply.body = serde_json::json!({"error":"resource not found: library item"});
                }
            }
            Some("listItems")
                if !reply.body["items"]
                    .as_array()
                    .is_some_and(|rows| rows.iter().all(matches_scope)) =>
            {
                return Err(DENIED);
            }
            Some("listItems") => {}
            _ => {}
        }
        Ok(reply)
    }

    pub(super) fn prepare(&self, instance: &str, lead: Option<&str>) -> Result<Operation> {
        let req = &self.request;
        let op = req["op"].as_str().ok_or(INVALID)?;
        if op == "inspect" {
            object(req, &["op"])?;
            return self
                .instance_id
                .is_none()
                .then_some(Operation::Inspect)
                .ok_or(INVALID);
        }
        if self.instance_id.as_deref() != Some(instance) || instance.is_empty() {
            return Err(super::STALE);
        }
        match op {
            "accountMe" => {
                object(req, &["op"])?;
                get("/api/v1/accounts/me", &[])
            }
            "listItems" | "getItem" => library_read(req, op == "getItem"),
            "registerItem" => {
                object(req, &["op", "body"])?;
                register(&req["body"])
            }
            _ if lead != Some(LEAD) => Err(DENIED),
            "listProjects" => {
                object(req, &["op", "limit", "offset"])?;
                let mut params = Vec::new();
                page(req, &mut params)?;
                get(PROJECTS, &params)
            }
            "addProject" => {
                object(req, &["op", "body"])?;
                let body = &req["body"];
                object(body, &["name"])?;
                let name = text(&body["name"], 512)?;
                if name.chars().count() > 128
                    || name.contains(['/', '\\', '\u{2028}', '\u{2029}'])
                    || matches!(name, "." | "..")
                {
                    return Err(INVALID);
                }
                post(PROJECTS, body, 4096, None)
            }
            "personalRun" | "sessionRun" => direct(req, op == "personalRun"),
            _ => Err(DENIED),
        }
    }
}
