//! Resolve platform artifacts before advertising or installing a component.
//! A public tag can precede its files by hours, or remain empty after a failed build.

use super::{
    asset_spec_for_component, parse_semver, repo_for_component, ReleaseRef, RELEASE_CHECK_TIMEOUT,
    USER_AGENT,
};
use reqwest::StatusCode;
use serde::Deserialize;

#[derive(Deserialize)]
struct Release {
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
    fn uploaded(&self, name: &str) -> bool {
        self.assets
            .iter()
            .any(|asset| asset.name == name && asset.state == "uploaded" && asset.size > 0)
    }
}

fn choose(
    id: &str,
    nightly: bool,
    releases: Vec<Release>,
    pending: &mut Option<String>,
) -> Result<Option<ReleaseRef>, String> {
    let repo = repo_for_component(id).ok_or("Unknown component")?;
    let mut candidates = releases
        .into_iter()
        .filter_map(|entry| {
            let tag = &entry.tag_name;
            let version = tag.strip_prefix('v').unwrap_or(tag);
            if entry.draft
                || !version.starts_with(|c: char| c.is_ascii_digit())
                || !version
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b".+-".contains(&b))
            {
                return None;
            }
            let parsed = parse_semver(version)?;
            if !nightly && (entry.prerelease || !parsed.pre.is_empty()) {
                return None;
            }
            Some((parsed, entry))
        })
        .collect::<Vec<_>>();
    candidates.sort_by_cached_key(|(version, _)| std::cmp::Reverse(version.clone()));
    for (_, entry) in candidates {
        let tag = &entry.tag_name;
        let mut release = super::parse_official_release_redirect(
            repo,
            &format!("/{repo}/releases/tag/{tag}"),
            nightly,
        )?;
        let (name, _) = asset_spec_for_component(id, &release)?;
        let checksum = format!("{name}.sha256");
        let uploaded = entry.uploaded(&name);
        release.checksums = std::iter::once(checksum.as_str())
            .chain(super::CHECKSUM_MANIFESTS.iter().copied())
            .filter(|file| entry.uploaded(file))
            .map(str::to_owned)
            .collect();
        if uploaded && !release.checksums.is_empty() {
            release.pending = pending.take();
            return Ok(Some(release));
        }
        let missing = if uploaded { &checksum } else { &name };
        pending.get_or_insert_with(|| format!(
            "{repo} {tag} is missing {missing}. The release may still be publishing. Check again later."
        ));
    }
    Ok(None)
}

fn status_error(stage: &str, repo: &str, status: StatusCode) -> String {
    let hint = match status {
        StatusCode::NOT_FOUND if stage == "Release list" => {
            "Repository unavailable or not accessible. Check the repository and access permissions."
        }
        StatusCode::NOT_FOUND => "File is unavailable. Refresh the release list and retry.",
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN | StatusCode::TOO_MANY_REQUESTS => {
            "Access denied or rate limited. Check permissions or retry later."
        }
        _ => "Check the network and retry.",
    };
    format!("{stage} for {repo} returned HTTP {status}. {hint}")
}

pub(super) async fn get(
    client: &reqwest::Client,
    url: &str,
    stage: &str,
    repo: &str,
) -> Result<reqwest::Response, String> {
    let mut request = client.get(url);
    if url.starts_with("https://api.github.com/repos/") {
        if let Ok(token) = std::env::var("GITHUB_TOKEN").or_else(|_| std::env::var("GH_TOKEN")) {
            if !token.trim().is_empty() {
                request = request.bearer_auth(token.trim());
            }
        }
    }
    let response = request.send().await.map_err(|e| {
        let kind = if e.is_timeout() {
            "timed out"
        } else {
            "failed"
        };
        format!("{stage} for {repo} {kind}. Check the network and retry.")
    })?;
    let status = response.status();
    if !status.is_success() {
        return Err(status_error(stage, repo, status));
    }
    Ok(response)
}

pub(super) async fn resolve(id: &str, channel: &str) -> Result<ReleaseRef, String> {
    let repo = repo_for_component(id).ok_or("Unknown component")?;
    let client = reqwest::Client::builder()
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .timeout(RELEASE_CHECK_TIMEOUT)
        .user_agent(USER_AGENT)
        .build()
        .map_err(|e| e.to_string())?;
    let url = format!("https://api.github.com/repos/{repo}/releases?per_page=12");
    fetch(&client, &url, id, repo, channel == "nightly").await
}

async fn fetch(
    client: &reqwest::Client,
    url: &str,
    id: &str,
    repo: &str,
    nightly: bool,
) -> Result<ReleaseRef, String> {
    tokio::time::timeout(RELEASE_CHECK_TIMEOUT, async {
        let mut page = 1;
        let mut pending = None;
        loop {
            let mut next = reqwest::Url::parse(url).map_err(|e| e.to_string())?;
            next.query_pairs_mut()
                .append_pair("page", &page.to_string());
            let response = get(client, next.as_str(), "Release list", repo).await?;
            // Use Link only as a continuation signal. Never follow its URL with credentials.
            let more = response
                .headers()
                .get(reqwest::header::LINK)
                .and_then(|value| value.to_str().ok())
                .is_some_and(|links| links.contains("rel=\"next\""));
            let entries = response
                .json()
                .await
                .map_err(|_| format!("Invalid release list for {repo}. Check again later."))?;
            if let Some(selected) = choose(id, nightly, entries, &mut pending)? {
                return Ok(selected);
            }
            if !more {
                return Err(pending.unwrap_or_else(|| {
                    format!(
                        "No published {}release for {repo}.",
                        if nightly { "" } else { "stable " }
                    )
                }));
            }
            page += 1;
        }
    })
    .await
    .map_err(|_| format!("Release list for {repo} timed out. Retry the check."))?
}

impl ReleaseRef {
    pub(super) fn for_installed(self, installed: Option<&str>) -> Result<Self, String> {
        if let Some(error) = &self.pending {
            if installed.is_some() && !super::is_newer_semver(installed, Some(&self.version)) {
                return Err(error.clone());
            }
        }
        Ok(self)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runtime_update::{download_from, meets_target, sha256_hex};
    use serde_json::json;
    use std::io::{Read, Write};
    use std::net::TcpListener;

    fn fixture(tag: &str, files: &[&str]) -> serde_json::Value {
        json!({
            "tag_name": tag, "prerelease": false, "draft": false,
            "assets": files.iter().map(|name| json!({"name":name,"size":1,"state":"uploaded"})).collect::<Vec<_>>()
        })
    }

    fn cua_files() -> (String, String) {
        let release = super::super::parse_official_release_redirect(
            "dcc-mcp/dcc-cua",
            "/dcc-mcp/dcc-cua/releases/tag/v1.32.0",
            false,
        )
        .unwrap();
        let name = asset_spec_for_component("dcc-cua", &release).unwrap().0;
        let checksum = format!("{name}.sha256");
        (name, checksum)
    }

    #[test]
    fn skips_empty_draft_and_unrelated_releases_without_offering_a_downgrade() {
        let (name, checksum) = cua_files();
        let mut draft = fixture("v1.34.0", &[]);
        draft["draft"] = true.into();
        let data = json!([
            draft,
            fixture("v1.35.0-rc.1", &[]),
            fixture("dcc-cua-browser-extension-v0.9.0", &[]),
            fixture("v1.33.0", &[]),
            fixture("v1.32.0", &[&name, &checksum])
        ]);
        let mut pending = None;
        let selected = choose(
            "dcc-cua",
            false,
            serde_json::from_value(data).unwrap(),
            &mut pending,
        )
        .unwrap()
        .unwrap();
        assert_eq!(selected.tag, "v1.32.0");
        assert_eq!(selected.checksums, vec![checksum.clone()]);
        assert!(selected.clone().for_installed(Some("1.31.1")).is_ok());
        for installed in ["1.32.0", "1.33.0"] {
            assert!(selected
                .clone()
                .for_installed(Some(installed))
                .unwrap_err()
                .contains("v1.33.0"));
        }
        assert!(choose("dcc-cua", false, Vec::new(), &mut pending)
            .unwrap()
            .is_none());
        assert!(pending.is_none());
        let partial = serde_json::from_value(json!([fixture("v1.32.0", &[&name])])).unwrap();
        assert!(choose("dcc-cua", false, partial, &mut pending)
            .unwrap()
            .is_none());
        assert!(pending.unwrap().contains(&checksum));
    }

    fn responses(replies: Vec<(u16, String)>) -> (String, std::thread::JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            for (status, body) in replies {
                let (mut stream, _) = listener.accept().unwrap();
                let mut request = [0u8; 4096];
                let _ = stream.read(&mut request).unwrap();
                let link = if status == 206 {
                    "Link: <https://example.invalid/page>; rel=\"next\"\r\n"
                } else {
                    ""
                };
                write!(stream, "HTTP/1.1 {status} Test\r\n{link}Connection: close\r\nContent-Length: {}\r\n\r\n{body}",body.len()).unwrap();
            }
        });
        (base, server)
    }

    #[tokio::test]
    async fn release_lookup_recovers_after_404_and_reports_offline_separately() {
        let (name, sha) = cua_files();
        let body = json!([fixture("v1.32.0", &[&name, &sha])]).to_string();
        let (url, server) = responses(vec![
            (404, String::new()),
            (403, String::new()),
            (200, "[]".into()),
            (200, body),
        ]);
        let client = reqwest::Client::builder()
            .no_proxy()
            .timeout(RELEASE_CHECK_TIMEOUT)
            .build()
            .unwrap();
        let check = || fetch(&client, &url, "dcc-cua", "dcc-mcp/dcc-cua", false);
        assert!(check().await.unwrap_err().contains("HTTP 404"));
        assert!(check().await.unwrap_err().contains("Access denied"));
        assert!(check().await.unwrap_err().contains("No published stable"));
        assert_eq!(check().await.unwrap().version, "1.32.0");
        server.join().unwrap();
        assert!(check().await.unwrap_err().contains("network"));
    }

    #[tokio::test]
    async fn paginates_the_same_origin_and_finds_the_digest_in_the_second_manifest() {
        let (name, checksum) = cua_files();
        let later = json!([fixture("v1.32.0", &[&name, &checksum])]).to_string();
        let digest = sha256_hex(b"verified");
        let (url, server) = responses(vec![
            (206, json!([fixture("v1.33.0", &[])]).to_string()),
            (200, later),
            (200, format!("{digest}  another-tool")),
            (200, format!("{digest}  tool")),
            (200, "verified".into()),
        ]);
        let client = reqwest::Client::builder()
            .no_proxy()
            .timeout(RELEASE_CHECK_TIMEOUT)
            .build()
            .unwrap();
        let release = fetch(&client, &url, "dcc-cua", "dcc-mcp/dcc-cua", false)
            .await
            .unwrap();
        assert_eq!(release.version, "1.32.0");
        assert!(release.pending.unwrap().contains("1.33.0"));
        let sources = ["SHA256SUMS".to_owned(), "checksums.txt".to_owned()];
        assert_eq!(
            download_from(&client, &url, &sources, "tool")
                .await
                .unwrap()
                .0,
            b"verified"
        );
        server.join().unwrap();
    }

    #[tokio::test]
    async fn separates_404_stages_and_verifies_the_retry_before_install() {
        let digest = sha256_hex(b"new");
        let (url, server) = responses(vec![
            (404, String::new()),
            (200, digest.clone()),
            (404, String::new()),
            (200, digest.clone()),
            (200, "bad".into()),
            (200, digest),
            (200, "new".into()),
        ]);
        let client = reqwest::Client::builder()
            .no_proxy()
            .timeout(RELEASE_CHECK_TIMEOUT)
            .build()
            .unwrap();
        let sources = ["tool.sha256".to_owned()];
        let attempt = || download_from(&client, &url, &sources, "tool");
        assert!(attempt().await.unwrap_err().contains("Checksum download"));
        assert!(attempt().await.unwrap_err().contains("Package download"));
        assert!(attempt().await.unwrap_err().contains("SHA-256 mismatch"));
        assert_eq!(attempt().await.unwrap().0, b"new");
        server.join().unwrap();
        assert!(!meets_target(None, "1.32.0"));
        assert!(!meets_target(Some("1.31.1"), "1.32.0"));
        assert!(!meets_target(Some("invalid"), "1.32.0"));
        assert!(meets_target(Some("1.32.0"), "1.32.0"));
    }
}
