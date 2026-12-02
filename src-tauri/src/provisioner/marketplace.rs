use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Runtime};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MarketplaceSource {
    pub id: String,
    pub name: String,
    pub source_type: String,
    pub manifest_path: String,
    pub plugin_count: u32,
    pub has_update: bool,
}

pub async fn list_sources<R: Runtime>(app: &AppHandle<R>) -> Vec<MarketplaceSource> {
    let args = vec![
        "marketplace".to_string(),
        "source".to_string(),
        "list".to_string(),
    ];
    let Ok(output) = crate::sidecar::run_cli(app, &args).await else {
        return fallback_sources();
    };
    if !output.success {
        return fallback_sources();
    }
    if output.stdout.trim().is_empty() {
        return fallback_sources();
    }
    serde_json::from_str::<Vec<MarketplaceSource>>(&output.stdout)
        .unwrap_or_else(|_| fallback_sources())
}

pub async fn sync<R: Runtime>(app: &AppHandle<R>, source_id: &str) -> Result<(), String> {
    if source_id.trim().is_empty() {
        return Err("marketplace source id cannot be empty".to_string());
    }
    let args = vec![
        "marketplace".to_string(),
        "update".to_string(),
        "--all".to_string(),
    ];
    let output = crate::sidecar::run_cli(app, &args).await?;
    if !output.success {
        return Err(format!(
            "marketplace update for {source_id} failed: {}",
            output.stderr.trim()
        ));
    }
    Ok(())
}

pub async fn search<R: Runtime>(app: &AppHandle<R>, query: &str) -> Result<Value, String> {
    let mut args = vec!["search".into(), "--limit=100".into()];
    if !query.trim().is_empty() {
        args.push(format!("--query={}", query.trim()));
    }
    run_marketplace(app, args).await
}

pub async fn installed<R: Runtime>(app: &AppHandle<R>) -> Result<Value, String> {
    run_marketplace(app, vec!["list-installed".into()]).await
}

pub async fn install<R: Runtime>(
    app: &AppHandle<R>,
    name: &str,
    source: &str,
    version: &str,
) -> Result<(), String> {
    if !name
        .as_bytes()
        .first()
        .is_some_and(u8::is_ascii_alphanumeric)
        || !name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
    {
        return Err("Invalid marketplace package name".into());
    }
    let catalog = search(app, name).await?;
    let matches_selection = catalog["hits"].as_array().is_some_and(|hits| {
        hits.iter().any(|hit| {
            hit["entry"]["name"] == name
                && hit["entry"]["version"].as_str().unwrap_or_default() == version
                && hit["source"]["url"] == source
                && hit["entry"]["policy"]["installation"] == "available"
        })
    });
    if !matches_selection {
        return Err(
            "The selected package or version is no longer available from this source.".into(),
        );
    }
    run_marketplace(
        app,
        vec!["install".into(), name.into(), format!("--source={source}")],
    )
    .await?;
    Ok(())
}

async fn run_marketplace<R: Runtime>(
    app: &AppHandle<R>,
    args: Vec<String>,
) -> Result<Value, String> {
    let mut command = ["--no-update-maintenance", "--output", "json", "marketplace"]
        .map(String::from)
        .to_vec();
    command.extend(args);
    let output = crate::sidecar::run_cli(app, &command).await?;
    if !output.success {
        let detail = output.stderr.trim();
        return Err(if detail.is_empty() {
            output.stdout.trim().to_owned()
        } else {
            detail.to_owned()
        });
    }
    serde_json::from_str(&output.stdout)
        .map_err(|error| format!("Invalid marketplace response: {error}"))
}

fn fallback_sources() -> Vec<MarketplaceSource> {
    vec![MarketplaceSource {
        id: "dcc-mcp-official".to_string(),
        name: "DCC-MCP Official".to_string(),
        source_type: "registry".to_string(),
        manifest_path: "bundled:dcc-mcp-marketplace".to_string(),
        plugin_count: 0,
        has_update: false,
    }]
}
