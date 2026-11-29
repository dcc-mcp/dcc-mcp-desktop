use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

const PROXY: &str = include_str!("mcp_sandbox.html");
const CSP: &str = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; frame-src 'self' about:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors http://tauri.localhost https://tauri.localhost tauri://localhost http://127.0.0.1:1420";
static PORT: OnceLock<Result<u16, String>> = OnceLock::new();

#[tauri::command]
pub fn mcp_app_sandbox(window: tauri::WebviewWindow) -> Result<String, String> {
    if window.label() != "main" {
        return Err("Only the main workspace can request the MCP Apps sandbox".into());
    }
    let port = PORT.get_or_init(start).clone()?;
    Ok(format!("http://127.0.0.1:{port}/mcp-app-sandbox"))
}

fn start() -> Result<u16, String> {
    let listener = TcpListener::bind(("127.0.0.1", 0)).map_err(|error| error.to_string())?;
    let port = listener
        .local_addr()
        .map_err(|error| error.to_string())?
        .port();
    std::thread::Builder::new()
        .name("mcp-app-sandbox".into())
        .spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { break };
                let _ = serve(&mut stream, port);
            }
        })
        .map_err(|error| error.to_string())?;
    Ok(port)
}

fn serve(stream: &mut TcpStream, port: u16) -> std::io::Result<()> {
    let timeout = Duration::from_secs(1);
    let started = Instant::now();
    let mut bytes = [0; 4096];
    let mut length = 0;
    while !bytes[..length].windows(4).any(|part| part == b"\r\n\r\n") {
        if length == bytes.len() || started.elapsed() >= timeout {
            return Ok(());
        }
        stream.set_read_timeout(Some(
            timeout
                .saturating_sub(started.elapsed())
                .max(Duration::from_millis(1)),
        ))?;
        let read = stream.read(&mut bytes[length..])?;
        if read == 0 {
            return Ok(());
        }
        length += read;
    }
    let request = String::from_utf8_lossy(&bytes[..length]);
    let mut lines = request.lines();
    let requested_host = format!("127.0.0.1:{port}");
    let ok = matches!(lines.next(), Some("GET /mcp-app-sandbox HTTP/1.1"))
        && lines.take_while(|line| !line.is_empty()).any(|line| {
            line.split_once(':').is_some_and(|(key, value)| {
                key.eq_ignore_ascii_case("host") && value.trim() == requested_host
            })
        });
    stream.set_write_timeout(Some(timeout))?;
    if ok {
        write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nReferrer-Policy: no-referrer\r\nContent-Security-Policy: {CSP}\r\nPermissions-Policy: camera=(), microphone=(), geolocation=(), clipboard-read=(), clipboard-write=()\r\nConnection: close\r\n\r\n{PROXY}", PROXY.len())
    } else {
        stream
            .write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn get(port: u16, path: &str, host: &str) -> String {
        let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
        write!(stream, "GET {path} HTTP/1.1\r\nHost: {host}\r\n\r\n").unwrap();
        let mut response = String::new();
        stream.read_to_string(&mut response).unwrap();
        response
    }

    #[test]
    fn proxy_only_serves_its_document_with_isolation_headers() {
        let port = start().unwrap();
        let host = format!("127.0.0.1:{port}");
        let response = get(port, "/mcp-app-sandbox", &host);
        assert!(response.starts_with("HTTP/1.1 200 OK\r\n"));
        assert!(response.contains("connect-src 'none'"));
        assert!(response.contains("frame-ancestors http://tauri.localhost"));
        assert!(response.contains("Permissions-Policy: camera=()"));
        assert!(response.contains("sandbox=\"allow-scripts\""));
        assert!(get(port, "/", &host).starts_with("HTTP/1.1 404"));
        assert!(get(port, "/mcp-app-sandbox", "rebound.test").starts_with("HTTP/1.1 404"));
    }
}
