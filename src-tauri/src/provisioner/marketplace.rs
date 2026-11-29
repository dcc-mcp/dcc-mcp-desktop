use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Runtime};

use crate::sidecar::run_cli;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MarketplaceSource {
    pub id: String,
    pub name: String,
    pub source_type: String,
    pub manifest_path: String,
    pub plugin_count: Option<u32>,
    pub has_update: Option<bool>,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct MarketplaceSearchPage {
    hits: Vec<MarketplaceSearchHit>,
}

#[derive(Debug, Deserialize, Serialize)]
struct MarketplaceSearchHit {
    source: MarketplaceSearchSource,
    entry: MarketplaceSearchEntry,
}

#[derive(Debug, Deserialize, Serialize)]
struct MarketplaceSearchSource {
    name: String,
}

#[derive(Debug, Deserialize, Serialize)]
struct MarketplaceSearchEntry {
    name: String,
    description: Option<String>,
    version: Option<String>,
    category: Option<String>,
    dcc: Option<Vec<String>>,
}

pub async fn search<R: Runtime>(
    app: &AppHandle<R>,
    query: &str,
    source: Option<&str>,
) -> Result<MarketplaceSearchPage, String> {
    let query = query.trim();
    if query.chars().count() > 100 || query.chars().any(char::is_control) {
        return Err(
            "Marketplace search requires at most 100 characters without control characters".into(),
        );
    }
    let mut args = vec![
        "--output",
        "json",
        "--non-interactive",
        "marketplace",
        "search",
        "--limit",
        "50",
    ];
    let query_arg = format!("--query={query}");
    if !query.is_empty() {
        args.push(&query_arg);
    }
    let source_arg = source.map(|name| format!("--source={name}"));
    if let Some(value) = source_arg.as_deref() {
        args.push(value);
    }
    let bytes = run_cli(app, &args).await?;
    serde_json::from_slice(&bytes).map_err(|error| format!("invalid marketplace search: {error}"))
}

#[derive(Deserialize)]
struct CliSource {
    name: String,
    url: String,
    origin: String,
}

pub async fn list_sources<R: Runtime>(
    app: &AppHandle<R>,
) -> Result<Vec<MarketplaceSource>, String> {
    let bytes = run_cli(app, &["--output", "json", "marketplace", "list"]).await?;
    let sources: Vec<CliSource> =
        serde_json::from_slice(&bytes).map_err(|err| format!("invalid marketplace list: {err}"))?;
    Ok(sources
        .into_iter()
        .map(|source| MarketplaceSource {
            id: source.name.clone(),
            name: source.name,
            source_type: source.origin,
            manifest_path: source.url,
            plugin_count: None,
            has_update: None,
        })
        .collect())
}

pub async fn sync<R: Runtime>(app: &AppHandle<R>, source_id: &str) -> Result<(), String> {
    if source_id.trim().is_empty() {
        return Err("marketplace source id cannot be empty".to_string());
    }
    run_cli(app, &["marketplace", "update", "--all"]).await?;
    Ok(())
}
