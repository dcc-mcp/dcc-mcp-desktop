use serde::Deserialize;
use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

const EMBEDDED_CATALOG_JSON: &str = include_str!("../../../config/dcc-catalog.json");

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DccCatalog {
    pub schema: String,
    pub products: Vec<DccCatalogEntry>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DccCatalogEntry {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub short_name: Option<String>,
    #[serde(default)]
    pub aliases: Vec<String>,
    pub protocol: String,
    #[serde(default)]
    pub adapter: Option<String>,
    #[serde(default)]
    pub bridge_skill: Option<String>,
    #[serde(default)]
    pub detection: Option<DccDetectionSpec>,
    #[serde(default)]
    pub package_managers: Option<DccPackageManagers>,
}

#[allow(dead_code)]
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DccDetectionSpec {
    #[serde(default)]
    pub command_names: Vec<String>,
    #[serde(default)]
    pub windows: Option<PlatformDetectionSpec>,
    #[serde(default)]
    pub macos: Option<PlatformDetectionSpec>,
    #[serde(default)]
    pub linux: Option<PlatformDetectionSpec>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlatformDetectionSpec {
    #[serde(default)]
    pub directory_roots: Vec<String>,
    #[serde(default)]
    pub directory_prefix: String,
    #[serde(default)]
    pub executable_rel_paths: Vec<String>,
    #[serde(default)]
    pub fixed_paths: Vec<String>,
    #[serde(default)]
    pub app_bundles: Vec<String>,
}

#[allow(dead_code)]
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DccPackageManagers {
    #[serde(default)]
    pub windows_winget: Option<String>,
    #[serde(default)]
    pub macos_brew_cask: Option<String>,
    #[serde(default)]
    pub linux_flatpak: Option<String>,
}

impl DccCatalogEntry {
    pub fn display_name(&self) -> &str {
        self.short_name.as_deref().unwrap_or(&self.name)
    }

    pub fn current_platform_installer(&self) -> Option<String> {
        let managers = self.package_managers.as_ref()?;
        #[cfg(target_os = "windows")]
        {
            managers
                .windows_winget
                .as_ref()
                .map(|id| format!("winget:{id}"))
        }
        #[cfg(target_os = "macos")]
        {
            managers
                .macos_brew_cask
                .as_ref()
                .map(|id| format!("brew-cask:{id}"))
        }
        #[cfg(target_os = "linux")]
        {
            managers
                .linux_flatpak
                .as_ref()
                .map(|id| format!("flatpak:{id}"))
        }
        #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
        {
            let _ = managers;
            None
        }
    }

    pub fn matches_token(&self, token: &str) -> bool {
        let normalized = normalize_token(token);
        if normalized.is_empty() {
            return false;
        }
        if normalize_token(&self.id) == normalized {
            return true;
        }
        if self
            .adapter
            .as_deref()
            .is_some_and(|adapter| normalize_token(adapter) == normalized)
        {
            return true;
        }
        self.aliases
            .iter()
            .any(|alias| normalize_token(alias) == normalized)
    }
}

impl DccCatalog {
    pub fn scannable_entries(&self) -> impl Iterator<Item = &DccCatalogEntry> {
        self.products
            .iter()
            .filter(|entry| entry.detection.is_some())
    }

    pub fn resolve(&self, raw_id: &str) -> Option<&DccCatalogEntry> {
        let normalized = normalize_token(raw_id);
        if normalized.is_empty() {
            return None;
        }
        if let Some(exact) = self
            .products
            .iter()
            .find(|entry| entry.matches_token(&normalized))
        {
            return Some(exact);
        }
        // Support legacy version-suffixed IDs like "maya-2025", "blender-4.2", "unreal-5.4".
        if let Some((prefix, suffix)) = normalized.rsplit_once('-') {
            if suffix.chars().any(|ch| ch.is_ascii_digit()) {
                return self
                    .products
                    .iter()
                    .find(|entry| entry.matches_token(prefix));
            }
        }
        None
    }

    pub fn merge_override(&mut self, override_catalog: DccCatalog) {
        for entry in override_catalog.products {
            if let Some(existing) = self
                .products
                .iter_mut()
                .find(|item| item.id.eq_ignore_ascii_case(&entry.id))
            {
                *existing = entry;
            } else {
                self.products.push(entry);
            }
        }
    }
}

pub fn normalize_token(raw: &str) -> String {
    raw.trim()
        .trim_start_matches('@')
        .strip_prefix("dcc-target:")
        .unwrap_or_else(|| raw.trim().trim_start_matches('@'))
        .trim()
        .to_ascii_lowercase()
}

pub fn parse_catalog_json(raw: &str) -> Result<DccCatalog, String> {
    let catalog: DccCatalog =
        serde_json::from_str(raw).map_err(|error| format!("invalid DCC catalog JSON: {error}"))?;
    if catalog.schema != "dcc-mcp.catalog/v1" {
        return Err(format!(
            "unsupported DCC catalog schema: {}",
            catalog.schema
        ));
    }
    Ok(catalog)
}

pub fn load_embedded_catalog() -> &'static DccCatalog {
    static CATALOG: OnceLock<DccCatalog> = OnceLock::new();
    CATALOG.get_or_init(|| {
        parse_catalog_json(EMBEDDED_CATALOG_JSON)
            .expect("embedded config/dcc-catalog.json must be valid dcc-mcp.catalog/v1")
    })
}

pub fn load_effective_catalog() -> DccCatalog {
    let mut catalog = load_embedded_catalog().clone();
    if let Some(override_path) = resolve_override_path() {
        if let Ok(raw) = fs::read_to_string(&override_path) {
            if let Ok(override_catalog) = parse_catalog_json(&raw) {
                catalog.merge_override(override_catalog);
            }
        }
    }
    catalog
}

fn resolve_override_path() -> Option<PathBuf> {
    if let Ok(explicit) = env::var("DCC_MCP_CATALOG_OVERRIDE") {
        let trimmed = explicit.trim();
        if !trimmed.is_empty() {
            let path = PathBuf::from(trimmed);
            if path.is_file() {
                return Some(path);
            }
        }
    }
    let home = env::var("USERPROFILE").or_else(|_| env::var("HOME")).ok()?;
    let default_override = Path::new(&home)
        .join(".dcc-mcp")
        .join("dcc-catalog.override.json");
    default_override.is_file().then_some(default_override)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn embedded_catalog_parses_and_resolves_aliases_and_legacy_versioned_ids() {
        let catalog = load_embedded_catalog();
        assert_eq!(catalog.schema, "dcc-mcp.catalog/v1");
        assert!(catalog.products.len() >= 40);
        assert!(catalog.scannable_entries().count() >= 8);

        assert_eq!(catalog.resolve("maya").unwrap().id, "maya");
        assert_eq!(catalog.resolve("maya-2025").unwrap().id, "maya");
        assert_eq!(catalog.resolve("blender-4.2").unwrap().id, "blender");
        assert_eq!(catalog.resolve("unreal-5.4").unwrap().id, "unreal");
        assert_eq!(catalog.resolve("cinema4d").unwrap().id, "c4d");
        assert_eq!(catalog.resolve("UE5").unwrap().id, "unreal");
        assert_eq!(
            catalog.resolve("substance3d_painter").unwrap().id,
            "substance-painter"
        );
    }

    #[test]
    fn catalog_override_can_register_custom_studio_dcc() {
        let mut catalog = load_embedded_catalog().clone();
        let override_json = r#"{
            "schema": "dcc-mcp.catalog/v1",
            "products": [
                {
                    "id": "studio-hydra",
                    "name": "Studio Hydra Viewer",
                    "aliases": ["hydra-viewer"],
                    "protocol": "python_socket",
                    "adapter": "studio-hydra",
                    "bridgeSkill": "studio-hydra"
                }
            ]
        }"#;
        let parsed = parse_catalog_json(override_json).unwrap();
        catalog.merge_override(parsed);
        let resolved = catalog.resolve("hydra-viewer").unwrap();
        assert_eq!(resolved.id, "studio-hydra");
        assert_eq!(resolved.adapter.as_deref(), Some("studio-hydra"));
    }
}
