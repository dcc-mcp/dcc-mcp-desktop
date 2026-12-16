//! The local receipt index and the model have different consumers. Keep the
//! authenticated receipt intact until verification, then project only the
//! fields needed by CueMesh. MCP text may duplicate a full JSON payload.
use serde_json::{json, Value};

fn filename(value: &mut Value) {
    let Some(raw) = value.as_str() else {
        *value = Value::Null;
        return;
    };
    if raw == "<unsaved>" || raw.is_empty() {
        return;
    }
    let name = raw.rsplit(['/', '\\']).next().unwrap_or_default();
    *value = if name.is_empty()
        || name.len() > 512
        || name.chars().any(char::is_control)
        || raw.contains("://")
        || name.contains(['?', '#', ':'])
    {
        Value::Null
    } else {
        json!(name)
    };
}

/// A Houdini path such as /obj/geo, a Maya DAG path and an Unreal asset
/// reference are editor identities. Keep them distinct from local filenames.
fn scene_fields(value: &mut Value) {
    match value {
        Value::Object(fields) => {
            fields.retain(|key, item| {
                match key.as_str() {
                    "project_dir" | "project_root" | "project_path" | "workspace_dir"
                    | "workspace_root" | "workspace_path" | "scene_directory" | "source_file"
                    | "executable" | "cwd" | "home_dir" | "prompt" => return false,
                    "scene_file" | "scene_path" | "scene_name" | "hip_file" | "file_path"
                    | "filepath" | "blend_file" | "filename" => filename(item),
                    _ => scene_fields(item),
                }
                true
            });
        }
        Value::Array(items) => items.iter_mut().for_each(scene_fields),
        _ => {}
    }
}

pub(super) fn instance(value: &Value) -> Value {
    let mut public = json!({});
    for field in [
        "instance_id",
        "instance_short",
        // Required by CueMesh Studio. select_instance already verified that
        // this is the registered editor's loopback host. Never expose mcp_url.
        "host",
        "dcc_type",
        "pid",
        "host_pid",
        "version",
        "dcc_version",
        "status",
        "stale",
        "display_id",
    ] {
        if let Some(item) = value
            .get(field)
            .filter(|item| !item.is_object() && !item.is_array())
        {
            public[field] = item.clone();
        }
    }
    if value["scene"].is_string() {
        public["scene"] = value["scene"].clone();
        filename(&mut public["scene"]);
    }
    public
}

pub(super) fn receipt(mut value: Value) -> Value {
    let mut public =
        json!({"_meta": {"dcc": {"instance_id": value["_meta"]["dcc"]["instance_id"]}}});
    for field in ["request_id", "success", "isError", "scene_name", "output"] {
        if let Some(item) = value.get_mut(field) {
            public[field] = item.take();
        }
    }
    scene_fields(&mut public);
    public
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scene_reads_expose_only_file_names_and_preserve_dcc_node_identities() {
        let result = receipt(json!({
            "_meta": {"dcc": {"instance_id":"owner","launch_path":"private"}},
            "request_id": "request-42", "scene_name": "C:/private/Lookdev.blend",
            "content": [{"type":"text","text":"unprojected private copy"}],
            "structuredContent": {"private":"raw"},
            "output": {"success": true, "prompt":"private",
              "context": {"scene_file":r"C:\private\Lookdev.blend","object_count":3,
                 "hip_file":"/home/private/decor.hip","project_dir":"private",
                 "objects":[{"path":"/obj/geo","node":"|Props|Crate","asset":"/Game/A"}]}}
        }));
        assert!(!result.to_string().contains("private"));
        assert_eq!(result["_meta"]["dcc"]["instance_id"], "owner");
        assert_eq!(result["request_id"], "request-42");
        assert_eq!(result["scene_name"], "Lookdev.blend");
        let context = &result["output"]["context"];
        assert_eq!(context["scene_file"], "Lookdev.blend");
        assert_eq!(context["object_count"], 3);
        assert_eq!(context["hip_file"], "decor.hip");
        assert_eq!(context["objects"][0]["path"], "/obj/geo");
        assert_eq!(context["objects"][0]["node"], "|Props|Crate");
        assert_eq!(context["objects"][0]["asset"], "/Game/A");
    }

    #[test]
    fn registration_and_failure_responses_do_not_leak_other_fields() {
        let row = instance(&json!({
            "instance_id":"owner","instance_short":"own","scene": r"\\private\studio\场景.ma",
            "dcc_type":"maya","metadata":{"project":"private"},"mcp_url":"private"
        }));
        assert_eq!(row["scene"], "场景.ma");
        assert_eq!(row["instance_id"], "owner");
        assert!(!row.to_string().contains("private"));
        let result = receipt(json!({
            "success":false, "isError":true, "error":"private", "scene_name":"scheme://private?q=1"
        }));
        assert_eq!(result["isError"], true);
        assert_eq!(result["success"], false);
        assert!(result["scene_name"].is_null());
        assert!(!result.to_string().contains("private"));
    }
}
