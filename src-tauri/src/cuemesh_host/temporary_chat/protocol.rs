//! A single native, text-only thread. No ordinary CueMesh session, prompts or work files.
use super::Result;
use crate::live_call::rpc::RpcClient;
use serde_json::{json, Value};
use std::env;
use std::path::Path;
use std::process::Command;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tempfile::TempDir;

const SETUP: Duration = Duration::from_secs(10);
const LIMIT: Duration = Duration::from_secs(100);
const DISABLED: &[&str] = &[
    "memories",
    "external_agent_memory_import",
    "hooks",
    "plugins",
    "apps",
    "shell_tool",
    "unified_exec",
];

pub(super) struct Room {
    rpc: Arc<RpcClient>,
    thread: String,
    // Destruction order matters. Close the process before releasing its scratch database.
    _scratch: TempDir,
}

enum Profile {
    Empty,
    Native,
}

const HOME_KEYS: [&str; 5] = [
    "USERPROFILE",
    "HOME",
    "CODEX_HOME",
    "LOCALAPPDATA",
    "APPDATA",
];

fn configure_home(child: &mut Command, scratch: &Path, profile: Profile) -> Result<()> {
    match profile {
        Profile::Empty => {
            for (key, directory) in HOME_KEYS
                .iter()
                .zip(["profile", "profile", "home", "local", "appdata"])
            {
                let path = scratch.join("bootstrap").join(directory);
                std::fs::create_dir_all(&path).map_err(|_| "isolation")?;
                child.env(key, path);
            }
        }
        Profile::Native => {
            // Only the provider opens its own login. Never copy credentials.
            for key in HOME_KEYS {
                if let Some(value) = env::var_os(key) {
                    child.env(key, value);
                }
            }
        }
    }
    Ok(())
}

fn launch(program: &Path, scratch: &Path, profile: Profile) -> Result<Arc<RpcClient>> {
    if !program.is_absolute() {
        return Err("unavailable");
    }
    let mut child = Command::new(program);
    child.env_clear();
    configure_home(&mut child, scratch, profile)?;
    for key in [
        "SystemRoot",
        "WINDIR",
        "ComSpec",
        "PATHEXT",
        "SystemDrive",
        "ProgramFiles",
        "NUMBER_OF_PROCESSORS",
        "PROCESSOR_ARCHITECTURE",
    ] {
        if let Some(value) = env::var_os(key) {
            child.env(key, value);
        }
    }
    let win = env::var_os("SystemRoot").ok_or("unavailable")?;
    let dir = Path::new(&win);
    child
        .current_dir(scratch)
        .env(
            "PATH",
            env::join_paths([dir.join("System32"), dir.to_owned()]).map_err(|_| "unavailable")?,
        )
        .env("TMP", scratch)
        .env("TEMP", scratch)
        .env("RUST_LOG", "off")
        .env("CODEX_SQLITE_HOME", scratch.join("state"))
        .arg("app-server")
        .arg("--log-dir")
        .arg(scratch.join("logs"));
    for feature in DISABLED {
        child.args(["--disable", *feature]);
    }
    for option in [
        "history.persistence=\"none\"",
        "sandbox_mode=\"read-only\"",
        "approval_policy=\"on-request\"",
        "web_search=\"disabled\"",
        "analytics.enabled=false",
        "feedback.enabled=false",
        "otel.log_user_prompt=false",
        "otel.log_agent_responses=false",
        "otel.log_sse_deltas=false",
        "otel.exporter=\"none\"",
        "otel.trace_exporter=\"none\"",
        "otel.metrics_exporter=\"none\"",
    ] {
        child.args(["-c", option]);
    }
    let rpc = RpcClient::launch(child, true).map_err(|_| "unavailable")?;
    rpc.request("initialize", json!({
        "clientInfo": {"name":"dcc-buddy","title":"DCC Buddy","version":env!("CARGO_PKG_VERSION")},
        "capabilities": {"experimentalApi":true}
    }), SETUP).map_err(|_| "unavailable")?;
    rpc.notify("initialized").map_err(|_| "unavailable")?;
    let config = rpc
        .request(
            "config/read",
            json!({
                "cwd":scratch, "includeLayers":false
            }),
            SETUP,
        )
        .map_err(|_| "isolation")?;
    if !private_config(&config) {
        return Err("isolation");
    }
    Ok(rpc)
}

pub(super) fn private_config(data: &Value) -> bool {
    let config = &data["config"];
    DISABLED.iter().all(|key| config["features"][*key] == false)
        && config["history"]["persistence"] == "none"
        && (config["web_search"] == "disabled" || config["web_search"]["mode"] == "disabled")
        && config["analytics"]["enabled"] == false
        && ["log_user_prompt", "log_agent_responses", "log_sse_deltas"]
            .iter()
            .all(|key| config["otel"][*key] == false)
        && ["exporter", "trace_exporter", "metrics_exporter"]
            .iter()
            .all(|key| {
                let value = &config["otel"][*key];
                value.is_null() || value == "none"
            })
}

pub(super) fn verify_start<'a>(data: &'a Value, model: &str) -> Result<&'a str> {
    let thread = &data["thread"];
    if data["isolatedDynamicTools"] != true
        || data["model"] != model
        || data["approvalPolicy"] != "on-request"
        || data["sandbox"]["type"] != "readOnly"
        || data["sandbox"]["networkAccess"] != false
        || data["runtimeWorkspaceRoots"] != json!([])
        || data["instructionSources"] != json!([])
        || thread["ephemeral"] != true
        || thread.get("path") != Some(&Value::Null)
        || thread["environments"] != json!([])
        || !thread["parentThreadId"].is_null()
        || !thread["forkedFromId"].is_null()
        || !thread["projectId"].is_null()
        || thread["turns"] != json!([])
    {
        return Err("isolation");
    }
    thread["id"]
        .as_str()
        .filter(|s| !s.is_empty() && s.len() <= 128)
        .ok_or("isolation")
}

impl Room {
    pub(super) fn start(program: &Path, model: &str) -> Result<Self> {
        let scratch = tempfile::Builder::new()
            .prefix("dcc-buddy-temporary-")
            .tempdir()
            .map_err(|_| "unavailable")?;
        // A new native state database may index every old rollout on first use.
        // Initialize it with an empty home, then reconnect using the same private
        // database and the provider's own login. Never share it between rooms.
        let bootstrap = launch(program, scratch.path(), Profile::Empty)?;
        bootstrap.shutdown(Duration::from_millis(600));
        drop(bootstrap);
        let rpc = launch(program, scratch.path(), Profile::Native)?;
        let reply = rpc.request("thread/start", json!({
            "model":model, "allowProviderModelFallback":false, "ephemeral":true, "isolatedDynamicTools":true,
            "dynamicTools":[], "environments":[],
            "baseInstructions":"You are DCC Buddy in a temporary text conversation. Use only the messages in this conversation.",
            "developerInstructions":"Reply in plain text. Do not use tools or retain any information for future conversations."
        }), SETUP).map_err(|_| "isolation")?;
        let thread = verify_start(&reply, model)?.to_owned();
        Ok(Self {
            rpc,
            thread,
            _scratch: scratch,
        })
    }

    #[cfg(test)]
    pub(super) fn scratch_path(&self) -> std::path::PathBuf {
        self._scratch.path().to_path_buf()
    }

    pub(super) fn stop(&self) {
        self.rpc.shutdown(Duration::from_millis(300));
    }

    pub(super) fn reply(&self, text: String) -> Result<String> {
        let started = Instant::now();
        let response = self
            .rpc
            .request(
                "turn/start",
                json!({
                    "threadId":self.thread, "input":[{"type":"text","text":text,"text_elements":[]}]
                }),
                SETUP,
            )
            .map_err(|_| "delivery")?;
        let turn = response["turn"]["id"]
            .as_str()
            .filter(|key| !key.is_empty())
            .ok_or("delivery")?;
        let mut answer = None;
        loop {
            let remaining = LIMIT.checked_sub(started.elapsed()).ok_or("timeout")?;
            let event = self
                .rpc
                .next_notification(remaining)
                .map_err(|_| "delivery")?;
            if let Some(text) = consume(&event, &self.thread, turn, &mut answer)? {
                return Ok(text);
            }
        }
    }
}

// Do not expose deltas, internal reasoning, tool payloads or raw provider errors.
pub(super) fn consume(
    event: &Value,
    thread: &str,
    turn: &str,
    answer: &mut Option<String>,
) -> Result<Option<String>> {
    let method = event["method"].as_str().unwrap_or("");
    let params = &event["params"];
    if event.get("id").is_some() || method == "error" {
        return Err("delivery");
    }
    if !matches!(method, "turn/completed" | "item/started" | "item/completed") {
        return Ok(None);
    }
    if params["threadId"] != thread {
        return Err("isolation");
    }
    if method == "turn/completed" {
        if params["turn"]["id"] != turn
            || params["turn"]["status"] != "completed"
            || !params["turn"]["error"].is_null()
        {
            return Err("delivery");
        }
        return answer.take().map(Some).ok_or("delivery");
    }
    if params["turnId"] != turn {
        return Err("isolation");
    }
    let item = &params["item"];
    if !item["memoryCitation"].is_null() {
        return Err("isolation");
    }
    match item["type"].as_str() {
        Some("agentMessage")
            if method == "item/completed"
                && (item["phase"].is_null() || item["phase"] == "final_answer") =>
        {
            let text = item["text"]
                .as_str()
                .filter(|s| !s.trim().is_empty() && s.len() <= 256 * 1024)
                .ok_or("delivery")?;
            *answer = Some(text.to_owned());
        }
        Some("userMessage" | "agentMessage" | "reasoning" | "contextCompaction") => {}
        _ => return Err("isolation"),
    }
    Ok(None)
}
