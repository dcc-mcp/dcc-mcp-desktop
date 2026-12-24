//! One local broker owns the descriptor for the lifetime of its listener.

use std::fs::{self, File, TryLockError};
use std::io::{self, Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde_json::{json, Value};

use super::{ROUTE, VERSION};

/// Result of probing the endpoint in a legacy discovery descriptor.
enum Legacy {
    /// No live listener was found; this process may claim discovery.
    Absent,
    /// A live Assistant broker confirmed itself; keep the existing descriptor.
    Confirmed,
    /// A listener answered but could not be identified as an Assistant broker.
    /// Discovery is left untouched and startup reports an error, never a handoff.
    Unrecognized(String),
}

pub(super) struct Publication {
    _lock: File,
    path: PathBuf,
    contents: Vec<u8>,
}

/// Do the potentially blocking legacy endpoint probe before taking the
/// Desktop shutdown lock. Only commit the prepared file if still running.
pub(super) struct Prepared {
    lock: File,
    path: PathBuf,
    contents: Vec<u8>,
    temp: tempfile::NamedTempFile,
}

impl Publication {
    #[cfg(test)]
    pub(super) fn claim(dir: &Path, host: &str) -> io::Result<Option<Self>> {
        match Prepared::new(dir, host)? {
            Some(prepared) => prepared.publish().map(Some),
            None => Ok(None),
        }
    }
}

/// The credential-free probe every Assistant broker must answer: a malformed
/// v1 envelope is rejected with a versioned error, so an arbitrary listener on
/// the port cannot impersonate a broker by merely accepting a connection.
const PROBE_TIMEOUT: Duration = Duration::from_secs(3);

/// The legacy probe can block for seconds. Never run it on the editor,
/// WebView or Tokio worker threads. Only the publisher can replace the file.
pub(super) async fn prepare(dir: &Path, host: &str) -> io::Result<Option<Prepared>> {
    let dir = dir.to_owned();
    let host = host.to_owned();
    tokio::task::spawn_blocking(move || Prepared::new(&dir, &host))
        .await
        .map_err(io::Error::other)?
}

/// Desktop stays alive when an independent service owns the profile. It must
/// reclaim discovery after that service idles out, without launching another
/// executable or moving an existing grant to a different broker.
pub(super) async fn wait_for_turn(
    dir: &Path,
    host: &str,
    stop: &tokio::sync::Notify,
    retry: Duration,
) -> io::Result<Option<Prepared>> {
    let acquire = async {
        loop {
            tokio::time::sleep(retry).await;
            if let Some(prepared) = prepare(dir, host).await? {
                return Ok(Some(prepared));
            }
        }
    };
    tokio::select! {
        biased;
        _ = stop.notified() => Ok(None),
        result = acquire => result,
    }
}

impl Prepared {
    /// `Ok(None)` means a confirmed legacy broker owns discovery. An
    /// unrecognized listener is an error so callers never treat it as a
    /// successful handoff.
    pub(super) fn new(dir: &Path, host: &str) -> io::Result<Option<Self>> {
        fs::create_dir_all(dir)?;
        let lock = File::options()
            .create(true)
            .write(true)
            .truncate(false)
            .open(dir.join("assistant-v1.lock"))?;
        match lock.try_lock() {
            Ok(()) => {}
            Err(TryLockError::WouldBlock) => return Ok(None),
            Err(TryLockError::Error(error)) => return Err(error),
        }
        let path = dir.join("assistant-v1.json");
        // Older Desktop builds published a descriptor without a lock.
        if let Some(address) = published_address(&path)? {
            match probe_legacy(address)? {
                Legacy::Absent => {}
                Legacy::Confirmed => return Ok(None),
                Legacy::Unrecognized(reason) => {
                    return Err(io::Error::new(io::ErrorKind::InvalidData, reason))
                }
            }
        }
        let contents = json!({
            "version": VERSION, "endpoint": format!("http://{host}{ROUTE}")
        })
        .to_string()
        .into_bytes();
        let mut temp = tempfile::NamedTempFile::new_in(dir)?;
        temp.write_all(&contents)?;
        Ok(Some(Self {
            lock,
            path,
            contents,
            temp,
        }))
    }

    pub(super) fn publish(self) -> io::Result<Publication> {
        self.temp.persist(&self.path).map_err(|error| error.error)?;
        Ok(Publication {
            _lock: self.lock,
            path: self.path,
            contents: self.contents,
        })
    }
}

/// Send a deliberately invalid envelope. Any Assistant broker rejects it with
/// the versioned v1 error envelope; an unrelated listener on the same port
/// cannot produce that response without implementing the protocol. No token is
/// sent and no grant is consumed, so the probe is safe against another broker.
fn probe_legacy(address: SocketAddr) -> io::Result<Legacy> {
    let stream = match TcpStream::connect_timeout(&address, PROBE_TIMEOUT) {
        Ok(stream) => stream,
        Err(error)
            if matches!(
                error.kind(),
                io::ErrorKind::ConnectionRefused
                    | io::ErrorKind::TimedOut
                    | io::ErrorKind::HostUnreachable
                    | io::ErrorKind::NetworkUnreachable
            ) =>
        {
            return Ok(Legacy::Absent)
        }
        Err(error) => return Err(error),
    };
    stream.set_read_timeout(Some(PROBE_TIMEOUT))?;
    stream.set_write_timeout(Some(PROBE_TIMEOUT))?;
    let request = format!(
        "POST {ROUTE} HTTP/1.1\r\nHost: {address}\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{{}}"
    );
    let mut stream = stream;
    stream.write_all(request.as_bytes())?;
    stream.flush()?;
    let mut response = Vec::new();
    // A timeout or early close is inconclusive, not a successful handoff.
    let _ = stream.take(8 * 1024).read_to_end(&mut response);
    if assistant_error_envelope(&response) {
        Ok(Legacy::Confirmed)
    } else {
        Ok(Legacy::Unrecognized(format!(
            "Unrecognized Assistant broker at {address}"
        )))
    }
}

fn assistant_error_envelope(response: &[u8]) -> bool {
    let text = String::from_utf8_lossy(response);
    let Some((_, body)) = text.split_once("\r\n\r\n") else {
        return false;
    };
    serde_json::from_str::<Value>(body.trim()).is_ok_and(|value| {
        value["version"] == VERSION && value["ok"] == false && value["error"].is_object()
    })
}

fn published_address(path: &Path) -> io::Result<Option<SocketAddr>> {
    let file = match File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error),
    };
    let mut bytes = Vec::new();
    file.take(4097).read_to_end(&mut bytes)?;
    let address = serde_json::from_slice::<Value>(&bytes)
        .ok()
        .and_then(|value| {
            let port = value["endpoint"]
                .as_str()?
                .strip_prefix("http://127.0.0.1:")?
                .strip_suffix(ROUTE)?
                .parse::<u16>()
                .ok()?;
            (value["version"] == VERSION && port > 0 && bytes.len() <= 4096)
                .then_some(SocketAddr::from((Ipv4Addr::LOCALHOST, port)))
        });
    address.map(Some).ok_or_else(|| {
        io::Error::new(
            io::ErrorKind::InvalidData,
            "Unexpected Assistant discovery descriptor",
        )
    })
}

impl Drop for Publication {
    fn drop(&mut self) {
        let mut current = Vec::new();
        if File::open(&self.path)
            .and_then(|file| file.take(4097).read_to_end(&mut current))
            .is_ok()
            && current == self.contents
        {
            let _ = fs::remove_file(&self.path);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    const ERROR_RESPONSE: &str = "HTTP/1.1 400 Bad Request\r\nContent-Type: application/json\r\n\r\n{\"version\":1,\"ok\":false,\"error\":{\"code\":\"invalid_request\"}}";

    /// Bind a listener that answers like a v1 Assistant broker.
    fn legacy_broker() -> SocketAddr {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let mut request = [0u8; 4096];
                let _ = stream.read(&mut request);
                let _ = stream.write_all(ERROR_RESPONSE.as_bytes());
            }
        });
        address
    }

    /// Bind a listener that accepts the connection but speaks another protocol.
    fn unrelated_listener() -> SocketAddr {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let mut request = [0u8; 4096];
                let _ = stream.read(&mut request);
                let _ = stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}");
            }
        });
        address
    }

    fn write_descriptor(path: &Path, address: SocketAddr) {
        let record = json!({"version": 1, "endpoint": format!("http://{address}{ROUTE}")});
        fs::write(path, record.to_string()).unwrap();
    }

    #[tokio::test]
    async fn desktop_waits_for_the_real_owner_and_takes_over_without_a_relaunch() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("assistant-v1.json");
        let service = Publication::claim(root.path(), "127.0.0.1:12341")
            .unwrap()
            .unwrap();
        let stop = tokio::sync::Notify::new();
        let host = "127.0.0.1:12342";
        assert!(prepare(root.path(), host).await.unwrap().is_none());
        let pending = wait_for_turn(root.path(), host, &stop, Duration::from_millis(5));
        tokio::pin!(pending);
        assert!(
            tokio::time::timeout(Duration::from_millis(22), &mut pending)
                .await
                .is_err()
        );
        assert_eq!(published_address(&path).unwrap().unwrap().port(), 12341);
        drop(service);
        let prepared = tokio::time::timeout(Duration::from_secs(3), pending)
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        assert!(!path.exists());
        let desktop = prepared.publish().unwrap();
        assert_eq!(published_address(&path).unwrap().unwrap().port(), 12342);
        assert!(prepare(root.path(), "127.0.0.1:12343")
            .await
            .unwrap()
            .is_none());
        drop(desktop);
        assert!(!path.exists());
    }

    #[tokio::test]
    async fn quitting_a_waiting_desktop_leaves_the_other_owner_untouched() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("assistant-v1.json");
        let service = Publication::claim(root.path(), "127.0.0.1:12341")
            .unwrap()
            .unwrap();
        let stop = tokio::sync::Notify::new();
        stop.notify_one();
        let pending = wait_for_turn(
            root.path(),
            "127.0.0.1:12342",
            &stop,
            Duration::from_secs(30),
        );
        assert!(tokio::time::timeout(Duration::from_secs(2), pending)
            .await
            .unwrap()
            .unwrap()
            .is_none());
        assert_eq!(published_address(&path).unwrap().unwrap().port(), 12341);
        drop(service);
        assert!(!path.exists());
    }

    #[test]
    fn only_one_owner_publishes_and_old_owner_cannot_remove_its_replacement() {
        let root = tempfile::tempdir().unwrap();
        let descriptor = root.path().join("assistant-v1.json");
        let lease = Publication::claim(root.path(), "127.0.0.1:23456")
            .unwrap()
            .unwrap();
        assert!(Publication::claim(root.path(), "127.0.0.1:23457")
            .unwrap()
            .is_none());
        assert_eq!(
            published_address(&descriptor).unwrap().unwrap().port(),
            23456
        );
        fs::write(&descriptor, b"replacement").unwrap();
        drop(lease);
        assert_eq!(fs::read(&descriptor).unwrap(), b"replacement");
    }

    #[test]
    fn confirmed_legacy_broker_is_preserved_and_stale_descriptor_can_be_reclaimed() {
        let root = tempfile::tempdir().unwrap();
        let descriptor = root.path().join("assistant-v1.json");
        let address = legacy_broker();
        write_descriptor(&descriptor, address);
        assert!(Publication::claim(root.path(), "127.0.0.1:23457")
            .unwrap()
            .is_none());
        assert_eq!(published_address(&descriptor).unwrap(), Some(address));
        // Once the broker is gone the same descriptor can be reclaimed.
        let free = TcpListener::bind("127.0.0.1:0").unwrap();
        let free_address = free.local_addr().unwrap();
        write_descriptor(&descriptor, free_address);
        drop(free);
        let lease = Publication::claim(root.path(), "127.0.0.1:23457")
            .unwrap()
            .unwrap();
        drop(lease);
        assert!(!descriptor.exists());
    }

    #[test]
    fn unrelated_listener_cannot_cause_a_silent_handoff() {
        let root = tempfile::tempdir().unwrap();
        let descriptor = root.path().join("assistant-v1.json");
        let address = unrelated_listener();
        let json = json!({"version": 1, "endpoint": format!("http://{address}{ROUTE}")});
        fs::write(&descriptor, json.to_string()).unwrap();
        let error = match Publication::claim(root.path(), "127.0.0.1:23457") {
            Ok(_) => panic!("an unrecognized listener must not be treated as a handoff"),
            Err(error) => error,
        };
        assert_eq!(error.kind(), io::ErrorKind::InvalidData);
        // The descriptor is preserved and never replaced by a handoff.
        assert_eq!(fs::read_to_string(&descriptor).unwrap(), json.to_string());
    }

    #[test]
    fn invalid_legacy_descriptor_cannot_send_a_probe_to_another_host() {
        let root = tempfile::tempdir().unwrap();
        let descriptor = root.path().join("assistant-v1.json");
        for endpoint in [
            "http://192.0.2.1:5000/assistant/v1",
            "http://127.0.0.1:0/assistant/v1",
            "http://127.0.0.1:4321/other",
        ] {
            let record = json!({"version": 1, "endpoint": endpoint}).to_string();
            fs::write(&descriptor, &record).unwrap();
            assert!(Publication::claim(root.path(), "127.0.0.1:23457").is_err());
            assert_eq!(fs::read_to_string(&descriptor).unwrap(), record);
        }
    }
}
