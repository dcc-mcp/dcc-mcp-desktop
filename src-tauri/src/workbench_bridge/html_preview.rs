//! Bounded text transport for the embedded server's inert report source.
//! This path never forwards caller-supplied auth or content across the bridge.
use super::{workbench_http_client, WorkbenchLoopbackHttpResponse};
use crate::cuemesh_host::hosted_loopback_endpoint;
use reqwest::{Response, StatusCode, Url};
use std::{collections::BTreeMap, time::Duration};

const SOURCE: &str = "/api/v1/files/html-source";
const MAX_SOURCE: usize = 2 * 1024 * 1024;
const UNAVAILABLE: &str = "HTML preview unavailable";

pub(super) fn handles(url: &Url, method: &reqwest::Method, explicit_preview: bool) -> bool {
    url.path() == SOURCE
        || (explicit_preview
            && method == reqwest::Method::GET
            && url.path() == "/api/workspace/file"
            && url.query_pairs().any(|(name, value)| {
                let path = value.to_ascii_lowercase();
                name == "path" && (path.ends_with(".html") || path.ends_with(".htm"))
            }))
}

fn is_current(origin: &str) -> bool {
    hosted_loopback_endpoint().is_some_and(|(base, token, lan)| !token && !lan && base == origin)
}

fn normalized_origin(origin: &str) -> Result<String, &'static str> {
    Url::parse(origin)
        .map(|url| url.origin().ascii_serialization())
        .map_err(|_| UNAVAILABLE)
}

pub(super) async fn fetch(url: Url, origin: &str) -> Result<WorkbenchLoopbackHttpResponse, String> {
    let expected = normalized_origin(origin)?;
    if !is_current(origin) || url.origin().ascii_serialization() != expected {
        return Err(UNAVAILABLE.into());
    }
    let source = url.path() == SOURCE;
    let request = workbench_http_client()
        .get(url)
        .timeout(Duration::from_secs(10));
    let response = request.send().await.map_err(|_| UNAVAILABLE)?;
    let result = read(response, source).await?;
    if !is_current(origin) {
        return Err(UNAVAILABLE.into());
    }
    Ok(result)
}

async fn read(
    mut response: Response,
    source: bool,
) -> Result<WorkbenchLoopbackHttpResponse, &'static str> {
    let status = response.status();
    let missing = !source && status == StatusCode::NOT_FOUND;
    if status != StatusCode::OK && !missing {
        return Err(UNAVAILABLE);
    }
    let mut headers = BTreeMap::new();
    for (name, value) in response.headers() {
        let name = name.as_str();
        match name {
            "location" | "content-range" | "www-authenticate" | "proxy-authenticate"
            | "content-encoding" | "transfer-encoding" => return Err(UNAVAILABLE),
            "content-type"
            | "content-length"
            | "cache-control"
            | "content-disposition"
            | "x-content-type-options"
            | "content-security-policy" => {
                let value = value.to_str().map_err(|_| UNAVAILABLE)?;
                if headers.insert(name.to_owned(), value.to_owned()).is_some() {
                    return Err(UNAVAILABLE);
                }
            }
            _ => {}
        }
    }
    let limit = if missing {
        0
    } else if source {
        MAX_SOURCE
    } else {
        MAX_SOURCE * 2
    };
    if let Some(length) = headers.get("content-length") {
        if length.parse::<usize>().map_err(|_| UNAVAILABLE)? > limit {
            return Err(UNAVAILABLE);
        }
    } else if source {
        return Err(UNAVAILABLE);
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| UNAVAILABLE)? {
        if chunk.len() > limit - bytes.len() {
            return Err(UNAVAILABLE);
        }
        bytes.extend_from_slice(&chunk);
    }
    if source && (bytes.is_empty() || bytes.contains(&0)) {
        return Err(UNAVAILABLE);
    }
    Ok(WorkbenchLoopbackHttpResponse {
        status: status.as_u16(),
        headers,
        body: String::from_utf8(bytes).map_err(|_| UNAVAILABLE)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    async fn fixture(head: &str, body: &[u8]) -> Response {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let mut response = format!("HTTP/1.1 {head}\r\nConnection: close\r\n\r\n").into_bytes();
        response.extend_from_slice(body);
        let task = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut request = [0; 1024];
            assert!(stream.read(&mut request).await.unwrap() > 0);
            stream.write_all(&response).await.unwrap();
        });
        let actual = workbench_http_client()
            .get(format!("http://{address}{SOURCE}"))
            .send()
            .await
            .unwrap();
        task.await.unwrap();
        actual
    }

    #[tokio::test]
    async fn preserves_exact_bytes_and_the_complete_static_receipt() {
        let bytes = "\u{feff}<p>报告</p>".as_bytes();
        let head = format!("200 OK\r\nContent-Length: {}\r\nContent-Type: text/plain; charset=utf-8\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nContent-Disposition: attachment\r\nContent-Security-Policy: default-src 'none'; sandbox", bytes.len());
        let response = read(fixture(&head, bytes).await, true).await.unwrap();
        assert_eq!(response.headers.len(), 6);
        assert_eq!(response.headers["content-length"], bytes.len().to_string());
        assert_eq!(response.body.as_bytes(), bytes);
        let missing = read(
            fixture("404 Not Found\r\nContent-Length: 0", b"").await,
            false,
        )
        .await
        .unwrap();
        assert_eq!(missing.status, 404);
        assert!(missing.body.is_empty());
    }

    #[tokio::test]
    async fn rejects_redirects_denials_malformed_and_oversize_sources() {
        for (head, data, source) in [
            ("404 Not Found\r\nContent-Length: 1", &b"a"[..], false),
            ("404 Not Found\r\nWWW-Authenticate: Bearer", b"", false),
            ("302 Found\r\nLocation: /other", b"", true),
            ("403 Forbidden", b"", true),
            ("200 OK\r\nContent-Length: 2097153", b"", true),
            ("200 OK\r\nContent-Length: 1", b"\xff", true),
            ("200 OK\r\nContent-Length: 1", b"\x00", true),
            ("200 OK\r\nContent-Length: 0", b"", true),
            ("200 OK\r\nContent-Length: 1\r\nContent-Encoding: gzip", b"x", true),
            ("200 OK\r\nContent-Type: text/plain\r\nContent-Type: text/html\r\nContent-Length: 1", b"x", true),
        ] {
            assert_eq!(read(fixture(head, data).await, source).await.unwrap_err(), UNAVAILABLE);
        }
    }

    #[tokio::test]
    async fn refuses_a_source_for_an_unregistered_endpoint() {
        let origin = "http://127.0.0.1:1";
        let url = Url::parse(&format!("{origin}{SOURCE}?path=report.htm")).unwrap();
        assert!(handles(&url, &reqwest::Method::GET, false));
        let metadata =
            Url::parse(&format!("{origin}/api/workspace/file?path=report.html")).unwrap();
        assert!(!handles(&metadata, &reqwest::Method::GET, false));
        assert!(handles(&metadata, &reqwest::Method::GET, true));
        assert!(!handles(&metadata, &reqwest::Method::PUT, true));
        assert_eq!(fetch(metadata, origin).await.unwrap_err(), UNAVAILABLE);
        assert_eq!(fetch(url, origin).await.unwrap_err(), UNAVAILABLE);
    }

    #[test]
    fn normalizes_default_port_origin() {
        let default_port =
            Url::parse("http://127.0.0.1:80/api/workspace/file?path=report.html").unwrap();
        assert_eq!(
            default_port.origin().ascii_serialization(),
            normalized_origin("http://127.0.0.1:80").unwrap()
        );
    }
}
