//! Static release distribution only. This router has no Assistant, grant or gateway.

use super::{
    preview_assets::{mime, PreviewAssets, PreviewSnapshot, CURRENT},
    single_header, ROUTE,
};
use axum::{
    body::Bytes,
    extract::State,
    http::{header, HeaderMap, HeaderValue, Method, StatusCode, Uri},
    response::{IntoResponse, Response},
    routing::any,
    Router,
};
use serde::Deserialize;
use std::{collections::HashMap, path::PathBuf, sync::Arc};
use tokio::sync::watch;

const BUILD: &str = include_str!("../../../docs/assistant-build-pin.json");
const PREVIEW_ZIP: &str = "DCC_BUDDY_ASSISTANT_PREVIEW_ZIP";
const WEB_ZIP: &str = "DCC_BUDDY_ASSISTANT_WEB_ZIP";
const CSP: &str = "default-src 'none'; script-src 'none'; style-src 'self'; img-src 'self'; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

fn zip_path(
    preview: Option<PathBuf>,
    web: Option<PathBuf>,
    exe: Option<PathBuf>,
) -> Option<PathBuf> {
    [preview, web]
        .into_iter()
        .flatten()
        .find(|path| !path.as_os_str().is_empty())
        .or_else(|| Some(exe?.parent()?.join("dcc-assistant-web.zip")))
}

#[derive(Deserialize)]
struct BuildPin {
    schema: String,
    upstream_repository: String,
    version: String,
    archive: String,
    sha256: String,
}

fn current_release(digest: &str, build: &str) -> bool {
    #[derive(Deserialize)]
    struct Inventory {
        sha256: String,
    }

    let (Ok(pin), Ok(inventory)) = (
        serde_json::from_str::<BuildPin>(build),
        serde_json::from_str::<Inventory>(CURRENT),
    ) else {
        return false;
    };
    pin.schema == "dcc-mcp/assistant-build-pin/v1"
        && pin.upstream_repository == "dcc-mcp/dcc-assistant"
        && pin.version.split('.').count() == 3
        && pin
            .version
            .split('.')
            .all(|part| !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_digit()))
        && pin.archive == format!("dcc-assistant-web-{}.zip", pin.version)
        && pin.sha256 == digest
        && inventory.sha256 == digest
}

struct PanelAssets {
    prefix: String,
    document: Bytes,
    zip: Bytes,
    files: HashMap<String, Bytes>,
}

impl PanelAssets {
    fn from_snapshot(snapshot: PreviewSnapshot) -> Result<Self, &'static str> {
        if !current_release(&snapshot.sha256, BUILD) {
            return Err("Panel ZIP does not match both current release pins");
        }
        // The verified stylesheet is a restricted ASCII asset name. Never
        // forward the release's standalone HTML or the native preview mount.
        let css = snapshot.assets.css;
        let document = format!(
            r#"<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="./{css}"></head><body><div id="root"></div></body></html>"#
        );
        Ok(Self {
            prefix: format!("{ROUTE}/ui/{}", snapshot.sha256),
            document: document.into(),
            zip: snapshot.zip.into(),
            files: snapshot
                .assets
                .files
                .into_iter()
                .map(|(path, bytes)| (path, Bytes::from(bytes)))
                .collect(),
        })
    }

    fn lookup(&self, path: &str) -> Option<(&'static str, Bytes)> {
        // Use the raw, encoded path verbatim. No decoding, normalization or
        // filesystem lookup can make a second spelling of a published key.
        let name = path.strip_prefix(&self.prefix)?;
        match name {
            "/index.html" => Some(("text/html; charset=utf-8", self.document.clone())),
            "/bundle.zip" => Some(("application/zip", self.zip.clone())),
            _ => Some((mime(name)?, self.files.get(name)?.clone())),
        }
    }
}

#[derive(Clone)]
struct Panel {
    host: Arc<str>,
    release: watch::Receiver<Option<PanelAssets>>,
}

fn configured_zip() -> Option<PathBuf> {
    zip_path(
        std::env::var_os(PREVIEW_ZIP).map(PathBuf::from),
        std::env::var_os(WEB_ZIP).map(PathBuf::from),
        std::env::current_exe().ok(),
    )
}

pub(super) fn router(host: String) -> Router {
    routes(Panel {
        host: host.into(),
        release: load(configured_zip()),
    })
}

fn load(path: Option<PathBuf>) -> watch::Receiver<Option<PanelAssets>> {
    let (publish, release) = watch::channel(None);
    let Some(path) = path else {
        return release;
    };
    // Never block discovery or native requests on an optional archive. Only
    // static reads wait for this one worker. A failed load closes the channel.
    tokio::task::spawn_blocking(move || {
        match PreviewAssets::open_snapshot(&path).and_then(PanelAssets::from_snapshot) {
            Ok(assets) => {
                let _ = publish.send(Some(assets));
            }
            Err(reason) => {
                crate::startup_diagnostic(&format!("Panel release unavailable: {reason}"))
            }
        }
    });
    release
}

fn routes(panel: Panel) -> Router {
    // Axum's get() also accepts HEAD. Explicitly admit GET only.
    Router::new()
        .route(&format!("{ROUTE}/ui/{{*path}}"), any(serve))
        .with_state(panel)
}

fn permitted(host: &str, headers: &HeaderMap) -> bool {
    single_header(headers, header::HOST) == Some(host)
        && !headers.contains_key(header::COOKIE)
        && !headers.contains_key(header::AUTHORIZATION)
        && !headers.contains_key(header::PROXY_AUTHORIZATION)
        && !headers.contains_key(header::TRANSFER_ENCODING)
        && (!headers.contains_key(header::CONTENT_LENGTH)
            || single_header(headers, header::CONTENT_LENGTH) == Some("0"))
        && (!headers.contains_key(header::ORIGIN)
            || single_header(headers, header::ORIGIN)
                .and_then(|value| value.strip_prefix("http://"))
                == Some(host))
        && (!headers.contains_key("sec-fetch-site")
            || matches!(
                single_header(headers, header::HeaderName::from_static("sec-fetch-site")),
                Some("none" | "same-origin")
            ))
}

async fn serve(
    State(mut panel): State<Panel>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
) -> Response {
    let response = if method != Method::GET {
        (StatusCode::METHOD_NOT_ALLOWED, [(header::ALLOW, "GET")]).into_response()
    } else if !permitted(&panel.host, &headers) {
        StatusCode::FORBIDDEN.into_response()
    } else if uri.query().is_some() || uri.authority().is_some() || uri.scheme().is_some() {
        StatusCode::NOT_FOUND.into_response()
    } else {
        let asset = panel
            .release
            .wait_for(Option::is_some)
            .await
            .ok()
            .and_then(|release| release.as_ref()?.lookup(uri.path()));
        match asset {
            Some((mime, body)) => ([(header::CONTENT_TYPE, mime)], body).into_response(),
            None => StatusCode::NOT_FOUND.into_response(),
        }
    };
    secure(response)
}

fn secure(mut response: Response) -> Response {
    response.headers_mut().extend([
        (header::CACHE_CONTROL, HeaderValue::from_static("no-store")),
        (
            header::CONTENT_SECURITY_POLICY,
            HeaderValue::from_static(CSP),
        ),
        (
            header::X_CONTENT_TYPE_OPTIONS,
            HeaderValue::from_static("nosniff"),
        ),
        (
            header::REFERRER_POLICY,
            HeaderValue::from_static("no-referrer"),
        ),
        (header::X_FRAME_OPTIONS, HeaderValue::from_static("DENY")),
        (
            header::HeaderName::from_static("cross-origin-resource-policy"),
            HeaderValue::from_static("same-origin"),
        ),
    ]);
    response
}

#[cfg(test)]
#[path = "tests/panel_assets.rs"]
mod tests;
