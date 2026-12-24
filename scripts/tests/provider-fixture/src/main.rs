use cuemesh_adapters::AdapterError;
use cuemesh_core::Directory;
use cuemesh_manifest::{AgentManifest, ManifestSet};
use cuemesh_persist::{SqliteStore, Store};
use cuemesh_server::runtime_providers::{
    OpenPrompt, OptionCategory, OptionChoice, ProviderCapabilities, ProviderKind, ReadOptions,
    RuntimeProvider, SessionOption, WriteOption,
};
use cuemesh_server::{serve, AppState};
use futures_util::{stream, StreamExt};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::env;
use std::error::Error;
use std::io::{Error as IoError, Write};
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::process;
use std::sync::Arc;
use tokio::net::TcpListener;
use tokio::sync::Mutex;

#[allow(dead_code)]
mod desktop_bridge {
    include!(concat!(env!("OUT_DIR"), "/desktop_cuemesh.rs"));
}

type FixtureResult<T> = Result<T, Box<dyn Error>>;

struct FixtureProvider {
    supported: bool,
    selections: Mutex<HashMap<(String, String), String>>,
}

impl FixtureProvider {
    fn new(supported: bool) -> Self {
        Self {
            supported,
            selections: Mutex::default(),
        }
    }

    async fn current(&self, session: &str, id: &str) -> String {
        self.selections
            .lock()
            .await
            .get(&(session.to_owned(), id.to_owned()))
            .cloned()
            .unwrap_or_else(|| match id {
                "model" => "small".into(),
                "thought_level" => "low".into(),
                _ => String::new(),
            })
    }
}

impl RuntimeProvider for FixtureProvider {
    fn id(&self) -> &'static str {
        if self.supported {
            "stream-fixture"
        } else {
            "unsupported-fixture"
        }
    }

    fn kind(&self) -> ProviderKind {
        ProviderKind::Agent
    }

    fn capabilities(&self) -> ProviderCapabilities {
        ProviderCapabilities {
            prompt: self.supported,
            model_options: self.supported,
            thought_level_options: self.supported,
        }
    }

    fn open_prompt<'a>(
        &'a self,
        _agent: &'a AgentManifest,
        session_id: &'a str,
        prompt: &'a str,
    ) -> OpenPrompt<'a> {
        Box::pin(async move {
            if !self.supported {
                return Err(AdapterError::Unsupported("fixture prompt".into()));
            }
            let model = self.current(session_id, "model").await;
            let thought_level = self.current(session_id, "thought_level").await;
            let chunks = vec![
                Ok(format!("model={model};thought={thought_level}; ")),
                Ok(format!("session={session_id};prompt={prompt}")),
            ];
            Ok(stream::iter(chunks).boxed())
        })
    }

    fn session_options<'a>(
        &'a self,
        _agent: &'a AgentManifest,
        session_id: &'a str,
    ) -> ReadOptions<'a> {
        Box::pin(async move {
            if !self.supported {
                return Err(AdapterError::Unsupported("fixture session options".into()));
            }
            Ok(vec![
                SessionOption {
                    id: "model".into(),
                    name: "Fixture model".into(),
                    category: OptionCategory::Model,
                    current_value: self.current(session_id, "model").await,
                    options: ["small", "large"]
                        .into_iter()
                        .map(|value| OptionChoice {
                            value: value.into(),
                            name: value.into(),
                        })
                        .collect(),
                },
                SessionOption {
                    id: "thought_level".into(),
                    name: "Fixture thought level".into(),
                    category: OptionCategory::ThoughtLevel,
                    current_value: self.current(session_id, "thought_level").await,
                    options: ["low", "high"]
                        .into_iter()
                        .map(|value| OptionChoice {
                            value: value.into(),
                            name: value.into(),
                        })
                        .collect(),
                },
            ])
        })
    }

    fn set_session_option<'a>(
        &'a self,
        _agent: &'a AgentManifest,
        session_id: &'a str,
        id: &'a str,
        value: &'a str,
    ) -> WriteOption<'a> {
        Box::pin(async move {
            if !self.supported {
                return Err(AdapterError::Unsupported(
                    "fixture session option writes".into(),
                ));
            }
            if !matches!(
                (id, value),
                ("model", "small" | "large") | ("thought_level", "low" | "high")
            ) {
                return Err(AdapterError::Unsupported(format!(
                    "fixture option {id}={value}"
                )));
            }
            self.selections
                .lock()
                .await
                .insert((session_id.into(), id.into()), value.into());
            Ok(())
        })
    }
}

fn argument<'a>(arguments: &'a [String], name: &str) -> FixtureResult<&'a str> {
    arguments
        .windows(2)
        .find_map(|pair| (pair[0] == name).then_some(pair[1].as_str()))
        .ok_or_else(|| {
            IoError::new(std::io::ErrorKind::InvalidInput, format!("missing {name}")).into()
        })
}

fn optional_argument<'a>(arguments: &'a [String], name: &str) -> Option<&'a str> {
    arguments
        .windows(2)
        .find_map(|pair| (pair[0] == name).then_some(pair[1].as_str()))
}

fn atomic_write(path: &Path, bytes: &[u8]) -> FixtureResult<()> {
    let temporary = path.with_extension("tmp");
    std::fs::write(&temporary, bytes)?;
    std::fs::rename(temporary, path)?;
    Ok(())
}

async fn run_server(arguments: &[String]) -> FixtureResult<()> {
    let manifest_dir = PathBuf::from(argument(arguments, "--manifest-dir")?);
    let data_dir = PathBuf::from(argument(arguments, "--data-dir")?);
    let token = argument(arguments, "--token")?.to_owned();
    std::fs::create_dir_all(&data_dir)?;

    let directory = Directory::new(ManifestSet::load(&manifest_dir)?);
    let store = Arc::new(SqliteStore::open(&data_dir.join("cuemesh.sqlite"))?);
    store.migrate().await?;
    let listener = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0)).await?;
    let bind: SocketAddr = listener.local_addr()?;
    let mut state = AppState::new(
        directory,
        store as Arc<dyn Store>,
        "local",
        bind.to_string(),
        Some(token),
    )?;
    state.register_runtime_provider(Arc::new(FixtureProvider::new(true)))?;
    state.register_runtime_provider(Arc::new(FixtureProvider::new(false)))?;
    state = state.with_manifest_directory(manifest_dir);

    let endpoint_path = data_dir.join("endpoint.json");
    let endpoint = json!({
        "product": "CueMesh",
        "pid": process::id(),
        "bind": bind,
        "token_required": true,
        "instance_id": state.instance_id,
    });
    atomic_write(&endpoint_path, serde_json::to_vec(&endpoint)?.as_slice())?;
    println!("READY {endpoint}");
    std::io::stdout().flush()?;

    let result = serve(listener, state).await;
    let _ = std::fs::remove_file(endpoint_path);
    result?;
    Ok(())
}

async fn run_request(arguments: &[String]) -> FixtureResult<()> {
    let base_url = argument(arguments, "--base-url")?.to_owned();
    let token = optional_argument(arguments, "--token").map(str::to_owned);
    let request: desktop_bridge::Request = serde_json::from_str(argument(arguments, "--request")?)?;
    let output: Value = match desktop_bridge::cuemesh_request(base_url, token, request).await {
        Ok(reply) => json!({"ok": true, "reply": reply}),
        Err(error) => json!({"ok": false, "error": error}),
    };
    println!("{}", serde_json::to_string(&output)?);
    Ok(())
}

#[tokio::main]
async fn main() -> FixtureResult<()> {
    let arguments: Vec<String> = env::args().collect();
    match arguments.get(1).map(String::as_str) {
        Some("serve") => run_server(&arguments[2..]).await,
        Some("request") => run_request(&arguments[2..]).await,
        _ => Err(IoError::new(
            std::io::ErrorKind::InvalidInput,
            "usage: cuemesh-provider-fixture <serve|request> [options]",
        )
        .into()),
    }
}
