//! Release Please can publish a stable tag before its signed assets are available.
//! Only a confirmed missing manifest permits looking up a complete tagged release.

use super::{REPO_SLUG, STABLE_UPDATER_ENDPOINT};
use dcc_mcp_desktop::app_migration::SimpleSemver;
use serde::Deserialize;
use std::time::Duration;
use tauri_plugin_updater::{Update, Updater};

#[derive(Deserialize)]
pub(super) struct Release {
    tag_name: String,
    draft: bool,
    prerelease: bool,
    assets: Vec<Asset>,
}

#[derive(Deserialize)]
struct Asset {
    name: String,
    state: String,
    size: u64,
}

impl Release {
    // Manual stable builds accept both 1.2.3 and v1.2.3. Keep the original
    // spelling for all asset URLs, even when comparing normalized versions.
    fn version_text(&self) -> &str {
        self.tag_name.strip_prefix('v').unwrap_or(&self.tag_name)
    }

    fn version(&self) -> Option<(u64, u64, u64)> {
        let version = SimpleSemver::parse(self.version_text())?;
        let canonical = format!("{}.{}.{}", version.major, version.minor, version.patch);
        (!self.draft && !self.prerelease && self.version_text() == canonical).then_some((
            version.major,
            version.minor,
            version.patch,
        ))
    }

    fn has_asset(&self, name: &str) -> bool {
        self.assets
            .iter()
            .any(|asset| asset.name == name && asset.state == "uploaded" && asset.size > 0)
    }

    fn asset_base(&self) -> String {
        format!(
            "https://github.com/{REPO_SLUG}/releases/download/{}/",
            self.tag_name
        )
    }
}

fn fallback_release(releases: &[Release]) -> Option<&Release> {
    let mut stable: Vec<_> = releases
        .iter()
        .filter_map(|release| Some((release.version()?, release)))
        .collect();
    stable.sort_by_key(|(version, _)| std::cmp::Reverse(*version));
    // The latest pointer can refer to a backport, or the upload may have
    // completed after the 404. Never bypass an existing newest manifest.
    let (_, newest) = stable.first()?;
    if newest
        .assets
        .iter()
        .any(|asset| asset.name == "latest.json")
    {
        return newest.has_asset("latest.json").then_some(*newest);
    }
    stable
        .into_iter()
        .skip(1)
        .map(|(_, release)| release)
        .find(|release| release.has_asset("latest.json"))
}

fn stable_version(value: &serde_json::Value) -> Result<&str, String> {
    value
        .as_str()
        .filter(|s| s.len() <= 64 && s.bytes().all(|c| c.is_ascii_digit() || c == b'.'))
        .filter(|s| SimpleSemver::parse(s).is_some())
        .ok_or_else(|| "Invalid stable upgrade requirement".into())
}

pub(super) fn restore(
    updater: &Updater,
    release: &Release,
    manifest: serde_json::Value,
) -> Result<Option<Update>, String> {
    if manifest["version"].as_str() != Some(release.version_text()) {
        return Err("Stable manifest version does not match its tag".into());
    }
    if let Some(floor) = manifest.get("min_direct_from") {
        stable_version(floor)?;
    }
    if let Some(bridge) = manifest.get("bridge_release") {
        let version = stable_version(&bridge["version"])?;
        let expected = format!("https://github.com/{REPO_SLUG}/releases/tag/v{version}");
        if bridge["url"] != expected {
            return Err("Unexpected stable bridge URL".into());
        }
    }
    // The plugin applies the running version and platform checks, uses the configured
    // public key, and requires the package signature to bind the manifest version.
    let Some(update) = updater
        .restore_update(manifest)
        .map_err(|e| e.to_string())?
    else {
        return Ok(None);
    };
    let name = update
        .download_url
        .as_str()
        .strip_prefix(&release.asset_base())
        .filter(|name| !name.contains(['/', '?', '#', '%']))
        .ok_or("Unexpected stable package URL")?;
    if update.signature.trim().is_empty()
        || !release.has_asset(name)
        || !release.has_asset(&format!("{name}.sig"))
    {
        return Err("Missing stable package or signature".into());
    }
    Ok(Some(update))
}

fn require_missing_manifest(status: reqwest::StatusCode) -> Result<(), String> {
    if status == reqwest::StatusCode::NOT_FOUND {
        Ok(())
    } else {
        Err(format!(
            "Stable update check failed ({status}). Please retry."
        ))
    }
}

pub(super) async fn check_fallback(updater: &Updater) -> Result<Option<Update>, String> {
    let client = reqwest::Client::builder()
        .https_only(true)
        .user_agent("dcc-buddy-updater")
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|e| e.to_string())?;

    // Tauri reports ReleaseNotFound for all non-success statuses, including 403 and 5xx.
    let response = client
        .get(STABLE_UPDATER_ENDPOINT)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    require_missing_manifest(response.status())?;
    let releases: Vec<Release> = client
        .get(format!(
            "https://api.github.com/repos/{REPO_SLUG}/releases?per_page=20"
        ))
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|e| e.to_string())?
        .json()
        .await
        .map_err(|e| e.to_string())?;
    let release = fallback_release(&releases)
        .ok_or("The stable update manifest is not available yet. Please retry later.")?;
    let manifest = client
        .get(format!("{}latest.json", release.asset_base()))
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|e| e.to_string())?
        .json()
        .await
        .map_err(|e| e.to_string())?;
    // Even a client already running the previous version cannot know it is current.
    match restore(updater, release, manifest)? {
        Some(update) => Ok(Some(update)),
        None => Err("The stable update feed is unavailable. Please check again later.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_confirmed_404_permits_a_fallback() {
        for code in [200, 204, 302, 403, 404, 429, 500, 503] {
            let status = reqwest::StatusCode::from_u16(code).unwrap();
            assert_eq!(require_missing_manifest(status).is_ok(), code == 404);
        }
    }

    #[test]
    fn missing_latest_pointer_can_recover_a_complete_higher_tag() {
        let release = |tag: &str, state: &str, size| Release {
            tag_name: tag.into(),
            draft: false,
            prerelease: false,
            assets: vec![Asset {
                name: "latest.json".into(),
                state: state.into(),
                size,
            }],
        };
        let mut releases = [
            release("v0.1.9", "uploaded", 1),
            release("v0.1.10", "uploaded", 1),
            release("v0.1.11", "uploaded", 0),
            release("v0.1.12", "new", 1),
            release("v0.1.13", "uploaded", 1),
        ];
        // The latest pointer may refer to an older backport or the list may have caught up.
        assert_eq!(fallback_release(&releases).unwrap().tag_name, "v0.1.13");
        releases[4].assets.clear();
        assert_eq!(fallback_release(&releases).unwrap().tag_name, "v0.1.10");
        releases[1].tag_name = "0.1.10".into();
        assert_eq!(fallback_release(&releases).unwrap().tag_name, "0.1.10");
        for tag in ["vv0.1.15", "0.1.16-beta.1", "0.01.17", "v0.1.18/other"] {
            assert!(release(tag, "uploaded", 1).version().is_none());
        }
    }

    #[test]
    fn ignores_drafts_prereleases_and_empty_versions_without_skipping_a_bad_manifest() {
        let mut releases = Vec::new();
        for (tag, draft, prerelease, complete) in [
            ("v0.1.9", false, false, true),
            ("v0.1.15", true, false, true),
            ("v0.1.16", false, true, true),
            ("nightly", false, false, true),
            ("v0.1.14", false, false, false),
            ("v0.1.13", false, false, false),
            ("v0.1.12", false, false, true),
        ] {
            releases.push(Release {
                tag_name: tag.into(),
                draft,
                prerelease,
                assets: if complete {
                    vec![Asset {
                        name: "latest.json".into(),
                        state: "uploaded".into(),
                        size: 1,
                    }]
                } else {
                    vec![]
                },
            });
        }
        assert_eq!(fallback_release(&releases).unwrap().tag_name, "v0.1.12");
        releases[4].assets.push(Asset {
            name: "latest.json".into(),
            state: "new".into(),
            size: 0,
        });
        assert!(fallback_release(&releases).is_none());
    }
}
