//! Opt-in, process-isolated integration test for the real desktop client.
//! This module and its listener are excluded from shipped builds.

use super::{
    foreground_review, local_runtimes, TEMPLATE_CODEBUDDY, TEMPLATE_CODEX, TEMPLATE_WORKBUDDY_ACP,
};
use axum::body::{to_bytes, Body};
use axum::extract::Request;
use axum::http::StatusCode;
use axum::middleware::{from_fn_with_state, Next};
use axum::response::{IntoResponse, Response};
use cuemesh_core::Directory;
use cuemesh_manifest::ManifestSet;
use cuemesh_persist::{SqliteStore, Store};
use cuemesh_server::{router, serve_until, AppState};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::{env, fs, time::Duration};

struct Boundary {
    echo: Option<String>,
    codebuddy: bool,
    store: Arc<SqliteStore>,
    created: Mutex<HashSet<String>>,
    submitted: Mutex<HashSet<String>>,
}

async fn restrict(
    axum::extract::State(boundary): axum::extract::State<Arc<Boundary>>,
    request: Request,
    next: Next,
) -> Response {
    let denied = || StatusCode::FORBIDDEN.into_response();
    let (parts, body) = request.into_parts();
    let Some(path) = parts.uri.path().strip_prefix("/api/v1/") else {
        return denied();
    };
    let segments: Vec<_> = path.split('/').collect();
    let id = |s: &str| {
        !s.is_empty()
            && s.len() < 128
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    };
    if parts.method == "GET" {
        let allowed = match segments.as_slice() {
            ["agents" | "runtimes" | "runtime" | "sessions" | "bots" | "runs" | "scheduler"]
            | ["accounts", "me"]
            | ["daemon", "status"]
            | ["settings", "preferences"] => true,
            ["agents", "codex" | "workbuddy" | "codebuddy", "run-options" | "engine-options"] => {
                true
            }
            ["sessions", s]
            | ["sessions", s, "events.json" | "acp-options" | "policy" | "messages" | "approvals" | "resume"
            | "provenance" | "runs"] => id(s) && s.starts_with("ses_"),
            ["runs", r] | ["runs", r, "events" | "commands"] => id(r),
            _ => false,
        };
        if !allowed {
            return denied();
        }
        return next.run(Request::from_parts(parts, body)).await;
    }
    let Ok(bytes) = to_bytes(body, 2048).await else {
        return denied();
    };
    let Ok(obj) = serde_json::from_slice::<Value>(&bytes) else {
        return denied();
    };
    let Some(fields) = obj.as_object() else {
        return denied();
    };
    let allowed = match (parts.method.as_str(), segments.as_slice()) {
        ("POST", ["sessions"]) => {
            fields.len() == 1
                && obj["agent_id"].as_str().is_some_and(|agent| {
                    let allowed = if boundary.codebuddy {
                        agent == "codebuddy"
                    } else {
                        matches!(agent, "codex" | "workbuddy")
                    };
                    allowed && boundary.created.lock().unwrap().insert(agent.to_owned())
                })
        }
        ("PUT", ["sessions", s, "acp-options"]) => {
            if !id(s) || !s.starts_with("ses_") || fields.len() != 2 {
                return denied();
            }
            match obj["configId"].as_str() {
                Some("model" | "thought_level") => obj["value"].as_str().is_some_and(|v| {
                    !v.is_empty() && v.len() <= 256 && !v.chars().any(char::is_control)
                }),
                Some("mode") if matches!(obj["value"].as_str(), Some("plan" | "read-only")) => {
                    matches!(boundary.store.get_session(s).await, Ok(Some(row)) if matches!(row.agent_id.as_str(), "workbuddy" | "codebuddy"))
                }
                _ => false,
            }
        }
        ("PUT", ["sessions", s, "policy"]) => {
            id(s)
                && s.starts_with("ses_")
                && fields.len() == 4
                && obj["session_id"] == **s
                && obj["permission_mode"] == "plan"
                && obj["expected_revision"].is_u64()
                && obj["account_id"].is_string()
        }
        ("POST", ["sessions", s, "runs"]) => {
            if !id(s) || !s.starts_with("ses_") || obj["options"] != json!({}) {
                return denied();
            }
            let Ok(Some(session)) = boundary.store.get_session(s).await else {
                return denied();
            };
            let agent = &session.agent_id;
            let destination = if boundary.codebuddy {
                let context =
                    json!({"kind":"other","app":"desktop","origin_source":"desktop","attrs":{}});
                let plain = agent == "codebuddy" && fields.len() == 3 && obj["context"] == context;
                if plain && boundary.echo.is_none() && obj["content"] == "DCC_PREFLIGHT" {
                    // A real denied request proves the composer reached this boundary.
                    // It cannot reach the run handler or scheduler without explicit opt-in.
                    let _ = fs::write("preflight", "blocked-before-enqueue");
                }
                plain
            } else {
                fields.len() == 2 && matches!(agent.as_str(), "codex" | "workbuddy")
            };
            let Some(nonce) = &boundary.echo else {
                return denied();
            };
            let message = format!(
                "Reply with exactly DCC_{nonce}_{agent}. Plain text only. Do not use tools."
            );
            destination
                && obj["content"] == message
                && boundary.submitted.lock().unwrap().insert(agent.clone())
        }
        _ => false,
    };
    if !allowed {
        return denied();
    }
    next.run(Request::from_parts(parts, Body::from(bytes)))
        .await
}

#[tokio::test(flavor = "current_thread")]
#[ignore = "requires an isolated launcher and authenticated local providers"]
async fn live_session_contract() {
    let home = PathBuf::from(env::var_os("CUEMESH_HOME").expect("Use the live contract recipe"));
    assert_eq!(
        home.canonicalize().unwrap(),
        env::current_dir().unwrap().canonicalize().unwrap()
    );
    assert!(home
        .file_name()
        .unwrap()
        .to_string_lossy()
        .starts_with("dcc-buddy-contract-"));
    let token = env::var("DCC_BUDDY_CONTRACT_TOKEN").expect("Missing private test capability");
    assert_eq!(token.len(), 64);
    let echo = env::var("DCC_BUDDY_CONTRACT_ECHO").ok();
    if let Some(nonce) = &echo {
        assert!(nonce.len() == 24 && nonce.bytes().all(|b| b.is_ascii_hexdigit()));
    }
    let manifests = home.join("manifests");
    let workspace = home.join("workspace");
    for path in [&manifests, &workspace] {
        fs::create_dir(path).unwrap();
    }
    let codebuddy = env::var("DCC_BUDDY_CONTRACT_AGENT").as_deref() == Ok("codebuddy");
    let templates = if codebuddy {
        vec![("codebuddy", TEMPLATE_CODEBUDDY)]
    } else {
        vec![
            ("codex", TEMPLATE_CODEX),
            ("workbuddy-acp", TEMPLATE_WORKBUDDY_ACP),
        ]
    };
    for (name, source) in &templates {
        fs::write(
            manifests.join(format!("desktop-{name}.cuemesh.yaml")),
            source.replace("__DCC_MCP_GATEWAY_URL__", "http://127.0.0.1:1/mcp"),
        )
        .unwrap();
    }
    let mut set = ManifestSet::load(&manifests).unwrap();
    assert_eq!(set.team.agents.len(), templates.len());
    for agent in &mut set.team.agents {
        agent.mcp_servers.items.clear();
        let acp = agent.entrypoints.get_mut("acp").unwrap();
        acp.extra.insert("automation_tools".into(), false.into());
        if agent.id == "codebuddy" {
            let command = acp.command.as_mut().unwrap();
            assert_eq!(command.as_slice(), ["codebuddy", "--acp"]);
            command.extend(
                [
                    "--no-session-persistence",
                    "--tools",
                    "",
                    "--strict-mcp-config",
                    "--mcp-config",
                    r#"{"mcpServers":{}}"#,
                ]
                .map(str::to_owned),
            );
        }
        if agent.id == "codex" {
            let command = acp.command.as_mut().unwrap();
            for feature in [
                "apps",
                "computer_use",
                "hooks",
                "plugins",
                "shell_tool",
                "shell_snapshot",
                "unified_exec",
                "multi_agent",
                "image_generation",
                "memories",
            ] {
                command.extend(["--disable".to_owned(), feature.to_owned()]);
            }
            for option in [
                "mcp_servers={}",
                "web_search=\"disabled\"",
                "sandbox_mode=\"read-only\"",
            ] {
                command.extend(["-c".to_owned(), option.to_owned()]);
            }
        }
    }
    let store = Arc::new(SqliteStore::open_memory().unwrap());
    store.migrate().await.unwrap();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let state = AppState::new(
        Directory::new(set),
        store.clone(),
        "local",
        addr.to_string(),
        Some(token),
    )
    .unwrap()
    .with_manifest_directory(manifests)
    .with_personal_directory(home.join("personal"))
    .with_artifact_directory(home.join("artifacts"))
    .with_accounts_directory(home.join("accounts"))
    .with_backup_directory(home.join("backups"));
    // This test is started as a single, dedicated process with one selected test.
    let path = env::var_os("DCC_BUDDY_CONTRACT_PATH").unwrap();
    // Resolve the same program as the real service before restricting the
    // provider PATH. The launcher must not guess a different npm entry.
    #[cfg(windows)]
    let fallback = cuemesh_server::desktop_codebuddy_launcher();
    #[cfg(not(windows))]
    let fallback = env::var_os("DCC_BUDDY_CONTRACT_FALLBACK").map(PathBuf::from);
    // SAFETY: this single-test worker has not started any provider processes.
    unsafe {
        env::remove_var("DCC_BUDDY_CONTRACT_TOKEN");
        env::remove_var("DCC_BUDDY_CONTRACT_ECHO");
        env::remove_var("DCC_BUDDY_CONTRACT_FALLBACK");
        env::remove_var("DCC_BUDDY_CONTRACT_AGENT");
        if env::var_os("WORKBUDDY_CODE_BIN").is_none() {
            if let Some(file) = fallback.filter(|file| file.is_absolute() && file.is_file()) {
                env::set_var("WORKBUDDY_CODE_BIN", file);
            }
        }
        env::set_var("PATH", path);
    }
    let mut state = local_runtimes::configure(state, workspace, true);
    let mut scoped = state.directory.set().clone();
    let assistant = scoped
        .team
        .agents
        .iter_mut()
        .find(|a| a.id == if codebuddy { "codebuddy" } else { "workbuddy" })
        .unwrap();
    let driver = assistant.entrypoints.get_mut("acp").unwrap();
    driver.extra.insert("automation_tools".into(), false.into());
    assert!(driver
        .command
        .as_ref()
        .unwrap()
        .windows(2)
        .any(|w| w == ["--tools", ""]));
    state.directory = Arc::new(Directory::new(scoped));
    let state = foreground_review::protect(state).unwrap();
    let identity = json!({"origin":format!("http://{addr}"),"instance":state.instance_id,"pid":std::process::id()});
    let gate = Arc::new(Boundary {
        echo,
        codebuddy,
        store,
        created: Mutex::new(HashSet::new()),
        submitted: Mutex::new(HashSet::new()),
    });
    // The production lifecycle owns the durable scheduler and provider teardown.
    // Only the restricted router is published to the test client. The scheduler
    // shares its store, notifications and health with that exact instance.
    let private_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let mut service = state.clone();
    service.bind = private_listener.local_addr().unwrap().to_string();
    service.token = Some(uuid::Uuid::new_v4().to_string());
    let app = router(state).layer(from_fn_with_state(gate, restrict));
    fs::write(home.join("ready.tmp"), identity.to_string()).unwrap();
    fs::rename(home.join("ready.tmp"), home.join("ready.json")).unwrap();
    let stop = |dir: PathBuf| async move {
        let start = std::time::Instant::now();
        while start.elapsed() < Duration::from_secs(240) && !dir.join("stop").exists() {
            tokio::time::sleep(Duration::from_millis(150)).await;
        }
    };
    let (lifecycle, endpoint) = tokio::join!(
        serve_until(private_listener, service, stop(home.clone())),
        async {
            axum::serve(listener, app)
                .with_graceful_shutdown(stop(home))
                .await
        }
    );
    lifecycle.unwrap();
    endpoint.unwrap();
}
