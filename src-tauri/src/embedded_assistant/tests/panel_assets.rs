use super::*;
use axum::{
    body::{to_bytes, Body},
    http::Request,
};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::time::Duration;
use tokio::time::timeout;
use tower::ServiceExt;

#[path = "panel_assets_broker.rs"]
mod broker;

const HOST: &str = "127.0.0.1:42916";

fn inventory() -> Value {
    serde_json::from_str(CURRENT).unwrap()
}

fn base() -> String {
    format!("{ROUTE}/ui/{}", inventory()["sha256"].as_str().unwrap())
}

// A staged ZIP is optional in CI. Derive the expected response independently
// of the production verifier, with the same upper bound on fixture reads.
fn installed_archive() -> Option<Vec<u8>> {
    use std::io::Read;
    let pin = inventory();
    let source = std::fs::File::open(configured_zip()?).ok()?;
    let mut bytes = Vec::new();
    source
        .take(pin["bytes"].as_u64()? + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    (format!("{:x}", Sha256::digest(&bytes)) == pin["sha256"]).then_some(bytes)
}

fn fixture() -> Router {
    let snapshot = PreviewSnapshot {
        sha256: inventory()["sha256"].as_str().unwrap().into(),
        zip: b"raw archive".to_vec(),
        assets: PreviewAssets {
            css: "assets/local.css".into(),
            files: HashMap::from([
                ("/host.js".into(), b"module".to_vec()),
                ("/assets/local.css".into(), b"stylesheet".to_vec()),
                ("/assets/logo.svg".into(), b"logo".to_vec()),
            ]),
        },
    };
    let (_, release) = watch::channel(Some(PanelAssets::from_snapshot(snapshot).unwrap()));
    routes(Panel {
        host: HOST.into(),
        release,
    })
}

fn get(path: &str) -> Request<Body> {
    Request::get(path)
        .header(header::HOST, HOST)
        .body(Body::empty())
        .unwrap()
}

async fn request(router: &Router, input: Request<Body>, status: StatusCode) -> Bytes {
    let uri = input.uri().clone();
    let response = timeout(Duration::from_secs(10), router.clone().oneshot(input))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(response.status(), status, "{uri}");
    let headers = response.headers();
    assert_eq!(headers[header::CACHE_CONTROL], "no-store");
    assert_eq!(headers[header::X_CONTENT_TYPE_OPTIONS], "nosniff");
    assert_eq!(headers[header::REFERRER_POLICY], "no-referrer");
    assert_eq!(headers[header::X_FRAME_OPTIONS], "DENY");
    assert_eq!(headers["cross-origin-resource-policy"], "same-origin");
    let csp = headers[header::CONTENT_SECURITY_POLICY].to_str().unwrap();
    for directive in [
        "default-src 'none'",
        "script-src 'none'",
        "connect-src 'none'",
        "style-src 'self'",
        "base-uri 'none'",
        "form-action 'none'",
        "frame-ancestors 'none'",
    ] {
        assert!(csp.split("; ").any(|item| item == directive), "{csp}");
    }
    assert!(!headers
        .keys()
        .any(|name| name.as_str().starts_with("access-control-")));
    assert!(!headers.contains_key(header::SET_COOKIE));
    assert!(!headers.contains_key(header::LOCATION));
    if status.is_success() {
        let expected = match uri.path().rsplit('/').next().unwrap() {
            "bundle.zip" => "application/zip",
            "index.html" => "text/html; charset=utf-8",
            file => mime(file).unwrap(),
        };
        assert_eq!(headers[header::CONTENT_TYPE], expected);
    }
    let body = to_bytes(response.into_body(), 32 * 1024 * 1024)
        .await
        .unwrap();
    assert_eq!(body.is_empty(), !status.is_success(), "{uri}");
    body
}

#[tokio::test]
async fn panel_document_is_inert_and_public_files_are_exact() {
    let router = fixture();
    let base = base();
    let mut document = get(&format!("{base}/index.html"));
    document
        .headers_mut()
        .insert("sec-fetch-site", HeaderValue::from_static("none"));
    let html = request(&router, document, StatusCode::OK).await;
    let html = std::str::from_utf8(&html).unwrap();
    assert!(html.contains(r#"<link rel="stylesheet" href="./assets/local.css">"#));
    assert!(html.ends_with(r#"<body><div id="root"></div></body></html>"#));
    for absent in [
        "<script",
        "onclick",
        "instance",
        "grant",
        "token",
        "http:",
        "https:",
        "/assistant/",
        "invoke",
    ] {
        assert!(!html.contains(absent), "{absent}");
    }
    for (file, content) in [
        ("host.js", "module"),
        ("assets/local.css", "stylesheet"),
        ("assets/logo.svg", "logo"),
        ("bundle.zip", "raw archive"),
    ] {
        let mut input = get(&format!("{base}/{file}"));
        input
            .headers_mut()
            .insert(header::ORIGIN, format!("http://{HOST}").parse().unwrap());
        input
            .headers_mut()
            .insert("sec-fetch-site", HeaderValue::from_static("same-origin"));
        assert_eq!(request(&router, input, StatusCode::OK).await, content);
    }
}

#[tokio::test]
async fn raw_path_has_one_spelling_and_no_fallback_or_command_routes() {
    let router = fixture();
    let base = base();
    for name in [
        "",
        "index.html?",
        "host.js?x",
        "bundle.zip?token=secret",
        "assets/local.css?x=1",
        "assets/missing.js",
        "HOST.js",
        "host.js/",
        "assets/../host.js",
        "./host.js",
        "assets/%2e%2e/host.js",
        "assets%2Flocal.css",
        "assets%5clocal.css",
        "%68ost.js",
        "/host.js",
        "assets//local.css",
        "../index.html",
        "assets/./local.css",
        "assets/nested/a.js",
        "assets/unknown.js.map",
        "NOTICE",
        "legal/agent-ui-LICENSE",
        "preview-current.json",
        "mount.js",
        "connect",
        "read",
        "dispatch",
        "progress",
        "invoke",
        "bootstrap",
    ] {
        request(
            &router,
            get(&format!("{base}/{name}")),
            StatusCode::NOT_FOUND,
        )
        .await;
    }
    for wrong in [
        format!("{ROUTE}/ui/latest/index.html"),
        format!("{ROUTE}/ui/{}/bundle.zip", "0".repeat(64)),
        format!("{base}0/host.js"),
        format!("http://{HOST}{base}/host.js"),
        format!("http://other.invalid{base}/index.html"),
    ] {
        request(&router, get(&wrong), StatusCode::NOT_FOUND).await;
    }
    for method in [
        Method::HEAD,
        Method::POST,
        Method::OPTIONS,
        Method::PUT,
        Method::DELETE,
    ] {
        let mut input = get(&format!("{base}/bundle.zip"));
        *input.method_mut() = method;
        request(&router, input, StatusCode::METHOD_NOT_ALLOWED).await;
    }
}

#[tokio::test]
async fn rejects_ambient_identity_cross_origin_and_ambiguous_headers() {
    let router = fixture();
    let path = format!("{}/bundle.zip", base());
    for (name, value) in [
        ("host", "localhost:42916"),
        ("host", "127.0.0.1:1"),
        ("host", "127.0.0.1"),
        ("host", "127.0.0.1:42916.invalid"),
        ("cookie", "session=test"),
        ("cookie", ""),
        ("authorization", "Bearer native-only"),
        ("proxy-authorization", "Basic test"),
        ("origin", "null"),
        ("origin", "https://auroraview.localhost"),
        ("origin", "http://127.0.0.1:42915"),
        ("origin", "https://127.0.0.1:42916"),
        ("sec-fetch-site", "same-site"),
        ("sec-fetch-site", "cross-site"),
        ("content-length", "1"),
        ("transfer-encoding", "chunked"),
    ] {
        let mut input = get(&path);
        input.headers_mut().insert(name, value.parse().unwrap());
        request(&router, input, StatusCode::FORBIDDEN).await;
    }
    let mut missing = get(&path);
    missing.headers_mut().remove(header::HOST);
    request(&router, missing, StatusCode::FORBIDDEN).await;
    for (name, value) in [
        ("host", HOST),
        ("origin", "http://127.0.0.1:42916"),
        ("sec-fetch-site", "none"),
    ] {
        let mut duplicate = get(&path);
        duplicate.headers_mut().insert(name, value.parse().unwrap());
        duplicate.headers_mut().append(name, value.parse().unwrap());
        request(&router, duplicate, StatusCode::FORBIDDEN).await;
    }
}

#[test]
fn configured_file_wins_without_directory_search_or_downgrade() {
    let preview = Some(PathBuf::from("explicit.zip"));
    let web = Some(PathBuf::from("web.zip"));
    let exe = Some(PathBuf::from("installed/dcc-buddy-service.exe"));
    assert_eq!(zip_path(preview.clone(), web.clone(), exe.clone()), preview);
    assert_eq!(
        zip_path(Some(PathBuf::new()), web.clone(), exe.clone()),
        web
    );
    assert_eq!(
        zip_path(None, None, exe),
        Some(PathBuf::from("installed/dcc-assistant-web.zip"))
    );
    assert_eq!(zip_path(None, None, None), None);
}

#[test]
fn both_compiled_pins_are_required_even_for_a_reviewed_preview() {
    let current = inventory();
    let digest = current["sha256"].as_str().unwrap();
    let previous: Value =
        serde_json::from_str(include_str!("../preview-preferences.json")).unwrap();
    let old = previous["sha256"].as_str().unwrap();
    assert!(current_release(digest, BUILD));
    assert!(!current_release(old, BUILD));
    assert!(!current_release(old, &BUILD.replace(digest, old)));
    assert!(!current_release(digest, &BUILD.replace(digest, old)));
    assert!(!current_release(digest, "{}"));
    for key in ["schema", "upstream_repository", "version", "archive"] {
        let mut pin: Value = serde_json::from_str(BUILD).unwrap();
        pin[key] = Value::String("unexpected".into());
        assert!(!current_release(digest, &pin.to_string()), "{key}");
    }
}

#[tokio::test]
async fn missing_invalid_or_directory_sources_do_not_publish_anything() {
    let dir = tempfile::tempdir().unwrap();
    let invalid = dir.path().join("invalid.zip");
    std::fs::write(&invalid, b"not a release").unwrap();
    for path in [
        None,
        Some(dir.path().to_owned()),
        Some(dir.path().join("missing.zip")),
        Some(invalid),
    ] {
        let router = routes(Panel {
            host: HOST.into(),
            release: load(path),
        });
        for name in ["index.html", "host.js", "bundle.zip"] {
            request(
                &router,
                get(&format!("{}/{name}", base())),
                StatusCode::NOT_FOUND,
            )
            .await;
        }
    }
}

#[tokio::test]
async fn installed_zip_and_public_files_share_one_verified_snapshot() {
    let Some(bytes) = installed_archive() else {
        return;
    };
    let pin = inventory();
    let dir = tempfile::tempdir().unwrap();
    let exe = dir.path().join("dcc-buddy-service.exe");
    let path = zip_path(None, None, Some(exe)).unwrap();
    std::fs::write(&path, &bytes).unwrap();
    let router = routes(Panel {
        host: HOST.into(),
        release: load(Some(path.clone())),
    });
    let base = base();
    let html = request(&router, get(&format!("{base}/index.html")), StatusCode::OK).await;
    assert!(std::str::from_utf8(&html)
        .unwrap()
        .contains(&format!(r#"href="./{}""#, pin["css"].as_str().unwrap())));

    // Change only the first local header's DOS timestamp. The archive still
    // opens, and even the individual public file digests remain unchanged.
    let mut replaced = bytes.clone();
    assert!(replaced.starts_with(b"PK\x03\x04"));
    replaced[10] ^= 1;
    let mut modified = zip::ZipArchive::new(std::io::Cursor::new(&replaced)).unwrap();
    for (name, expected) in pin["assets"].as_object().unwrap() {
        let mut file = modified.by_name(name).unwrap();
        let mut digest = Sha256::new();
        std::io::copy(&mut file, &mut digest).unwrap();
        assert_eq!(format!("{:x}", digest.finalize()), *expected, "{name}");
    }
    std::fs::write(&path, &replaced).unwrap();
    let archive = request(&router, get(&format!("{base}/bundle.zip")), StatusCode::OK).await;
    assert_eq!(archive.len(), bytes.len());
    assert!(archive.as_ref() == bytes);
    assert_eq!(format!("{:x}", Sha256::digest(&archive)), pin["sha256"]);
    for (name, expected) in pin["assets"].as_object().unwrap() {
        let file = request(&router, get(&format!("{base}/{name}")), StatusCode::OK).await;
        assert_eq!(
            format!("{:x}", Sha256::digest(file)),
            expected.as_str().unwrap(),
            "{name}"
        );
    }
    let replacement = routes(Panel {
        host: HOST.into(),
        release: load(Some(path)),
    });
    request(
        &replacement,
        get(&format!("{base}/bundle.zip")),
        StatusCode::NOT_FOUND,
    )
    .await;
}
