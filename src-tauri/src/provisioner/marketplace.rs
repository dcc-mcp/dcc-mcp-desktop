use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::PathBuf;
use tauri::{AppHandle, Runtime};

use dcc_mcp_sdk::marketplace::{
    default_config_path, marketplace_root_or_default, MarketplaceService, MarketplaceSourceOrigin,
};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct MarketplaceSource {
    pub id: String,
    pub name: String,
    pub source_type: String,
    pub manifest_path: String,
    pub plugin_count: Option<u32>,
    pub has_update: Option<bool>,
}

fn build_service() -> MarketplaceService {
    build_service_at(marketplace_root_or_default(), default_config_path().ok())
}

fn build_service_at(root: PathBuf, config_path: Option<PathBuf>) -> MarketplaceService {
    let service = MarketplaceService::new(root);
    match config_path {
        Some(path) => service.with_config_path(path),
        None => service,
    }
}

fn origin_label(origin: &MarketplaceSourceOrigin) -> &'static str {
    match origin {
        MarketplaceSourceOrigin::Builtin => "builtin",
        MarketplaceSourceOrigin::Config => "config",
        MarketplaceSourceOrigin::Env => "env",
        MarketplaceSourceOrigin::Explicit => "explicit",
    }
}

fn map_sources(service: &MarketplaceService) -> Result<Vec<MarketplaceSource>, String> {
    let sources = service
        .list_sources()
        .map_err(|err| format!("failed to list marketplace sources: {err}"))?;
    Ok(sources
        .into_iter()
        .map(|source| MarketplaceSource {
            id: source.name.clone(),
            name: source.name,
            source_type: origin_label(&source.origin).to_string(),
            manifest_path: source.url,
            plugin_count: None,
            has_update: None,
        })
        .collect())
}

pub async fn list_sources<R: Runtime>(
    _app: &AppHandle<R>,
) -> Result<Vec<MarketplaceSource>, String> {
    tauri::async_runtime::spawn_blocking(|| map_sources(&build_service()))
        .await
        .map_err(|error| format!("Marketplace source scan failed to join: {error}"))?
}

pub async fn sync<R: Runtime>(_app: &AppHandle<R>, source_id: &str) -> Result<(), String> {
    if source_id.trim().is_empty() {
        return Err("marketplace source id cannot be empty".to_string());
    }
    let source_id = source_id.to_string();
    let handle = tauri::async_runtime::handle();
    tauri::async_runtime::spawn_blocking(move || {
        handle
            .block_on(build_service().update(None, true, None))
            .map(|_| ())
            .map_err(|error| format!("marketplace update for {source_id} failed: {error}"))
    })
    .await
    .map_err(|error| format!("Marketplace update task failed to join: {error}"))?
}

pub async fn search<R: Runtime>(_app: &AppHandle<R>, query: &str) -> Result<Value, String> {
    search_with(&build_service(), query).await
}

async fn search_with(service: &MarketplaceService, query: &str) -> Result<Value, String> {
    let normalized_query = (!query.trim().is_empty()).then(|| query.trim().to_string());
    let result = service
        .search(normalized_query, None, Vec::new(), Some(100), false)
        .await
        .map_err(|error| error.to_string())?;
    serde_json::to_value(result).map_err(|error| format!("Invalid marketplace response: {error}"))
}

pub async fn installed<R: Runtime>(_app: &AppHandle<R>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(|| installed_with(&build_service()))
        .await
        .map_err(|error| format!("Installed marketplace query failed to join: {error}"))?
}

fn installed_with(service: &MarketplaceService) -> Result<Value, String> {
    let list = service
        .list_installed(None)
        .map_err(|error| error.to_string())?;
    serde_json::to_value(list).map_err(|error| format!("Invalid marketplace response: {error}"))
}

pub async fn install<R: Runtime>(
    _app: &AppHandle<R>,
    name: &str,
    source: &str,
    version: &str,
) -> Result<(), String> {
    let name = name.to_string();
    let source = source.to_string();
    let version = version.to_string();
    let handle = tauri::async_runtime::handle();
    tauri::async_runtime::spawn_blocking(move || {
        handle.block_on(install_with(&build_service(), &name, &source, &version))
    })
    .await
    .map_err(|error| format!("Marketplace install task failed to join: {error}"))?
}

async fn install_with(
    service: &MarketplaceService,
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
    let catalog = service
        .search(
            Some(name.to_string()),
            None,
            vec![source.to_string()],
            Some(100),
            false,
        )
        .await
        .map_err(|error| error.to_string())?;
    let matches_selection = catalog.hits.iter().any(|hit| {
        hit.entry.name == name
            && hit.entry.version.as_deref().unwrap_or_default() == version
            && hit.source.url == source
            && serde_json::to_value(&hit.entry.policy)
                .ok()
                .and_then(|policy| {
                    policy
                        .get("installation")
                        .and_then(Value::as_str)
                        .map(|mode| mode == "available")
                })
                .unwrap_or(true)
    });
    if !matches_selection {
        return Err(
            "The selected package or version is no longer available from this source.".into(),
        );
    }
    service
        .install(
            name.to_string(),
            None,
            vec![source.to_string()],
            false,
            false,
        )
        .await
        .map(|_| ())
        .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn unique_temp_dir(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "dcc-desktop-marketplace-{label}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn inproc_marketplace_lists_searches_and_installs_without_cli_subprocess() {
        let dir = unique_temp_dir("roundtrip");
        let skill_src = dir.join("skill-src");
        fs::create_dir_all(&skill_src).unwrap();
        fs::write(
            skill_src.join("SKILL.md"),
            "---\nname: studio-rig-helper\ndescription: Rigging utilities for Maya and Blender\ndcc: maya\nversion: 1.2.0\n---\n# Studio Rig Helper\n",
        )
        .unwrap();

        let catalog_path = dir.join("catalog.json");
        let catalog_json = serde_json::json!({
            "schema_version": 1,
            "entries": [{
                "name": "studio-rig-helper",
                "version": "1.2.0",
                "description": "Rigging utilities for Maya and Blender",
                "category": "rigging",
                "dcc": ["maya", "blender"],
                "policy": {
                    "installation": "available",
                    "authentication": "none"
                },
                "install": {
                    "type": "path",
                    "url": skill_src.to_string_lossy()
                }
            }]
        });
        fs::write(
            &catalog_path,
            serde_json::to_string_pretty(&catalog_json).unwrap(),
        )
        .unwrap();

        let config_path = dir.join("sources.json");
        let service = build_service_at(dir.join("root"), Some(config_path));
        let catalog_url = catalog_path.to_string_lossy().into_owned();
        service.add_source(&catalog_url).unwrap();

        let sources = map_sources(&service).unwrap();
        assert!(sources.iter().any(|item| item.manifest_path == catalog_url));

        let hits = tauri::async_runtime::block_on(service.search(
            Some("studio-rig".to_string()),
            None,
            vec![catalog_url.clone()],
            Some(10),
            false,
        ))
        .unwrap();
        assert_eq!(hits.hits.len(), 1);
        assert_eq!(hits.hits[0].entry.name, "studio-rig-helper");

        assert!(tauri::async_runtime::block_on(install_with(
            &service,
            "../invalid",
            &catalog_url,
            "1.2.0"
        ))
        .is_err());

        tauri::async_runtime::block_on(install_with(
            &service,
            "studio-rig-helper",
            &catalog_url,
            "1.2.0",
        ))
        .unwrap();

        let installed = installed_with(&service).unwrap();
        let packages = installed["packages"].as_array().unwrap();
        assert_eq!(packages.len(), 1);
        assert_eq!(packages[0]["name"], "studio-rig-helper");

        let service_for_blocking = service.clone();
        let handle = tauri::async_runtime::handle();
        tauri::async_runtime::block_on(async move {
            tauri::async_runtime::spawn_blocking(move || {
                handle.block_on(service_for_blocking.update(None, true, None))
            })
            .await
            .unwrap()
            .unwrap();
        });

        let _ = fs::remove_dir_all(&dir);
    }
}
