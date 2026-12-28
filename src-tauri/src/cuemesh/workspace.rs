//! Read-only access to the selected CueMesh service. Only a bound read_file may
//! use the execution protocol. No generic dispatch, local filesystem or process access.
use super::{loopback_url, valid_resource_id};
use reqwest::Url;
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
pub enum Read {
    Nodes,
    NodeFile(NodeFile),
    Task {
        run_id: String,
    },
    Commands {
        run_id: String,
    },
    Output {
        artifact_id: String,
        session_id: String,
        read_token: String,
        start_line: u32,
        char_offset: u32,
    },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NodeFile {
    run_id: String,
    attempt: u32,
    node_id: String,
    instance_id: String,
    runtime_version: String,
    cwd: String,
    base_commit: String,
    path: String,
}

fn worker_id(value: &str) -> bool {
    (1..=96).contains(&value.len())
        && value.as_bytes()[0].is_ascii_alphanumeric()
        && value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
}

impl NodeFile {
    fn validate(&self) -> Result<(), String> {
        let named_target = self
            .node_id
            .strip_prefix("ssh:")
            .or_else(|| self.node_id.strip_prefix("sandbox:"));
        if !self
            .run_id
            .strip_prefix("node_")
            .is_some_and(|id| id.len() == 32 && id.bytes().all(|c| c.is_ascii_hexdigit()))
            || self.attempt != 1
            || (self.node_id != "local" && !named_target.is_some_and(worker_id))
            || !worker_id(&self.instance_id)
            || !worker_id(&self.runtime_version)
            || !worker_id(&self.base_commit)
            || !valid_resource_id(&self.cwd)
            || self.cwd.len() > 4096
            || self.path.len() > 4096
            || self.path.contains([':', '\\'])
            || self.path.split('/').any(|part| {
                !valid_resource_id(part) || part.eq_ignore_ascii_case(".git") || part.ends_with('.')
            })
        {
            return Err("Invalid CueMesh task file scope".into());
        }
        Ok(())
    }

    pub(super) fn payload(&self, authenticated: bool) -> Result<Value, String> {
        if !authenticated {
            return Err("An authenticated CueMesh owner connection is required".into());
        }
        self.validate()?;
        Ok(json!({
            "mode": "execution", "goal": "Read a task workspace file",
            "target_node": self.node_id, "execution_node": self.node_id,
            "expected_instance_id": self.instance_id, "runtime_version": self.runtime_version,
            "workspace": self.cwd, "wait_for_ack": true,
            "arguments": { "action": "read_file", "run_id": self.run_id, "attempt": self.attempt, "path": self.path }
        }))
    }

    fn project(&self, data: &Value) -> Result<Value, String> {
        let output = &data["output"];
        if data["ok"] != true
            || data["local_fallback"] != false
            || data["status"] != "ready"
            || data["desktop_capability"] != "headless"
            || data["resolved_node_id"] != self.node_id
            || data["execution_node"] != self.node_id
            || data["resolved_instance_id"] != self.instance_id
            || data["task_id"] != self.run_id
            || data["session_id"] != format!("session_{}", self.run_id)
            || output["protocol"] != "cuemesh.node.v1"
            || output["runtime_version"] != self.runtime_version
            || output["run_id"] != self.run_id
            || output["attempt"] != self.attempt
            || output["workspace"]["cwd"] != self.cwd
            || output["workspace"]["base_commit"] != self.base_commit
            || !output["pending"].is_null()
            || !output["command_receipt"].is_null()
        {
            return Err("Unconfirmed CueMesh file owner".into());
        }
        let text = output["result"]["text"]
            .as_str()
            .filter(|text| text.len() <= 32 * 1024 && !text.contains('\0'))
            .ok_or("Invalid CueMesh file result")?;
        Ok(json!({"text":text}))
    }
}

fn identifier(value: &str) -> Result<&str, String> {
    if valid_resource_id(value) && value.len() <= 200 && !value.contains(['/', '\\']) {
        Ok(value)
    } else {
        Err("Invalid CueMesh workspace identifier".into())
    }
}

impl Read {
    pub(super) fn path(&self, base: &Url) -> Result<Vec<&str>, String> {
        // Receipts may include read tokens even on a service without bearer auth.
        if base.scheme() != "https" && !loopback_url(base) {
            return Err("Remote workspace requires HTTPS or loopback".into());
        }
        Ok(match self {
            Self::Nodes => vec!["mesh", "nodes"],
            Self::NodeFile(_) => vec!["mesh", "dispatch"],
            Self::Task { run_id } => vec!["tasks", identifier(run_id)?],
            Self::Commands { run_id } => vec!["runs", identifier(run_id)?, "commands"],
            Self::Output {
                artifact_id,
                session_id,
                read_token,
                ..
            } => {
                identifier(session_id)?;
                if !valid_resource_id(read_token) || read_token.len() > 512 {
                    return Err("Invalid CueMesh output grant".into());
                }
                vec![
                    "artifacts",
                    identifier(artifact_id)?,
                    "tool-output",
                    "range",
                ]
            }
        })
    }

    pub(super) fn append_query(&self, url: &mut Url) {
        if let Self::Output {
            session_id,
            read_token,
            start_line,
            char_offset,
            ..
        } = self
        {
            url.query_pairs_mut()
                .append_pair("session_id", session_id)
                .append_pair("read_token", read_token)
                .append_pair("start_line", &start_line.to_string())
                .append_pair("char_offset", &char_offset.to_string());
        }
    }

    pub(super) fn project(&self, mut data: Value) -> Result<Value, String> {
        if let Self::NodeFile(file) = self {
            return file.project(&data);
        }
        if let Self::Task { run_id } = self {
            // Never forward the original prompt, private options, lease or worker errors.
            if data["id"].as_str() != Some(run_id) {
                return Err("CueMesh task identity changed".into());
            }
            if data["last_error"].as_str() == Some(cuemesh_core::RECONCILIATION_REQUIRED_ERROR) {
                data["needs_reconciliation"] = Value::Bool(true);
            }
            if let Some(task) = data.as_object_mut() {
                task.retain(|key, _| {
                    matches!(
                        key.as_str(),
                        "id" | "kind"
                            | "agent_id"
                            | "session_id"
                            | "source"
                            | "status"
                            | "attempts"
                            | "execution_dir"
                            | "worker_id"
                            | "original_outcome_unconfirmed"
                            | "context"
                            | "execution_node"
                            | "resolved_node_id"
                            | "resolved_instance_id"
                            | "needs_reconciliation"
                            | "local_fallback"
                    )
                });
            }
        }
        Ok(data)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cuemesh::Request;
    use serde_json::json;

    fn read(value: Value) -> Read {
        let Request::Workspace(read) = serde_json::from_value(value).unwrap() else {
            panic!("Expected workspace read")
        };
        read
    }

    #[test]
    fn roster_and_task_reads_only_use_fixed_routes() {
        let url = Url::parse("https://mesh.example.test").unwrap();
        let nodes = read(json!({"kind":"workspace","op":"nodes"}));
        assert_eq!(nodes.path(&url).unwrap(), ["mesh", "nodes"]);
        let task = read(json!({"kind":"workspace","op":"task","run_id":"r1"}));
        assert_eq!(task.path(&url).unwrap(), ["tasks", "r1"]);
        let commands = read(json!({"kind":"workspace","op":"commands","run_id":"r1"}));
        assert_eq!(commands.path(&url).unwrap(), ["runs", "r1", "commands"]);
        assert!(task.project(json!({"id":"other"})).is_err());
        let fenced = task
            .project(json!({
                "id":"r1","last_error":cuemesh_core::RECONCILIATION_REQUIRED_ERROR
            }))
            .unwrap();
        assert_eq!(fenced, json!({"id":"r1","needs_reconciliation":true}));
        assert_eq!(
            task.project(
                json!({"id":"r1","attempts":2,"prompt":"private","options_json":"private"})
            )
            .unwrap(),
            json!({"id":"r1","attempts":2})
        );
        for id in ["", ".", "..", "a/b", "a\\b", " invalid", "a\nb"] {
            assert!(Read::Task { run_id: id.into() }.path(&url).is_err());
        }
        assert!(serde_json::from_value::<Request>(json!({
            "kind":"workspace","op":"dispatch"
        }))
        .is_err());
    }

    #[test]
    fn node_file_is_an_explicit_authenticated_bound_read_only() {
        let id = "node_0123456789abcdef0123456789abcdef";
        let request = json!({
            "kind":"workspace","op":"node_file","run_id":id,"attempt":1,
            "node_id":"ssh:build","instance_id":"worker-a","runtime_version":"0.17.0",
            "cwd":"/checkout","base_commit":"abc","path":"reports/result.txt"
        });
        let read_op = read(request.clone());
        let Read::NodeFile(ref file) = read_op else {
            unreachable!()
        };
        assert!(file.payload(false).is_err());
        assert_eq!(
            file.payload(true).unwrap(),
            json!({
                "mode":"execution","goal":"Read a task workspace file","wait_for_ack":true,
                "target_node":"ssh:build","execution_node":"ssh:build",
                "expected_instance_id":"worker-a","runtime_version":"0.17.0","workspace":"/checkout",
                "arguments":{"action":"read_file","run_id":id,"attempt":1,"path":"reports/result.txt"}
            })
        );
        assert!(read_op
            .path(&Url::parse("http://service.invalid").unwrap())
            .is_err());
        assert_eq!(
            read_op
                .path(&Url::parse("https://service.invalid").unwrap())
                .unwrap(),
            ["mesh", "dispatch"]
        );
        for (key, value) in [
            ("node_id", json!("self")),
            ("node_id", json!("ssh:bad host")),
            ("run_id", json!("other")),
            ("attempt", json!(0)),
            ("instance_id", json!("")),
            ("path", json!("../other")),
            ("path", json!("a//b")),
            ("path", json!("x/.GiT/config")),
            ("path", json!("C:\\file")),
            ("path", json!("/root")),
            ("path", json!("x:stream")),
        ] {
            let mut invalid = request.clone();
            invalid[key] = value;
            let Read::NodeFile(invalid) = read(invalid) else {
                unreachable!()
            };
            assert!(invalid.payload(true).is_err());
        }
        let mut mutation = request;
        mutation["action"] = json!("command");
        assert!(serde_json::from_value::<Request>(mutation).is_err());
        let response = json!({
            "ok":true,"status":"ready","local_fallback":false,"desktop_capability":"headless",
            "resolved_node_id":"ssh:build","execution_node":"ssh:build","resolved_instance_id":"worker-a",
            "task_id":id,"session_id":format!("session_{id}"),
            "output":{"protocol":"cuemesh.node.v1","runtime_version":"0.17.0","run_id":id,"attempt":1,
                "workspace":{"cwd":"/checkout","base_commit":"abc"},"result":{"text":"ok","other":"private"}}
        });
        assert_eq!(
            read_op.project(response.clone()).unwrap(),
            json!({"text":"ok"})
        );
        for field in [
            "/local_fallback",
            "/execution_node",
            "/resolved_node_id",
            "/resolved_instance_id",
            "/session_id",
            "/task_id",
            "/output/run_id",
            "/output/attempt",
            "/output/workspace/cwd",
            "/output/workspace/base_commit",
            "/output/protocol",
            "/output/runtime_version",
        ] {
            let mut invalid = response.clone();
            *invalid.pointer_mut(field).unwrap() = Value::Null;
            assert!(read_op.project(invalid).is_err());
        }
        let mut oversized = response;
        oversized["output"]["result"]["text"] = json!("x".repeat(32769));
        assert!(read_op.project(oversized).is_err());
    }

    #[test]
    fn output_is_a_scoped_range_never_a_file_or_a_plaintext_remote_request() {
        let mut url = Url::parse("http://127.0.0.1:1").unwrap();
        let mut payload = json!({
            "kind":"workspace","op":"output","artifact_id":"art_1","session_id":"sess",
            "read_token":"opaque&scope","start_line":12,"char_offset":4
        });
        let output = read(payload.clone());
        assert_eq!(
            output.path(&url).unwrap(),
            ["artifacts", "art_1", "tool-output", "range"]
        );
        output.append_query(&mut url);
        assert_eq!(
            url.query(),
            Some("session_id=sess&read_token=opaque%26scope&start_line=12&char_offset=4")
        );
        assert!(output
            .path(&Url::parse("http://remote.test").unwrap())
            .is_err());
        payload["file"] = json!("../data");
        assert!(serde_json::from_value::<Request>(payload.clone()).is_err());
        payload.as_object_mut().unwrap().remove("file");
        payload["read_token"] = json!("");
        assert!(read(payload).path(&url).is_err());
    }
}
