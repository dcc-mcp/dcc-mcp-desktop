//! One local broker owns the descriptor for the lifetime of its listener.

use std::fs::{self, File, TryLockError};
use std::io::{self, Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde_json::{json, Value};

use super::{ROUTE, VERSION};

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
        Prepared::new(dir, host)?.map(Prepared::publish).transpose()
    }
}

impl Prepared {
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
            match TcpStream::connect_timeout(&address, Duration::from_secs(3)) {
                Err(error) if error.kind() == io::ErrorKind::ConnectionRefused => {}
                Ok(_) => return Ok(None),
                Err(error) => return Err(error),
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
    fn live_legacy_listener_is_preserved_and_stale_descriptor_can_be_reclaimed() {
        let root = tempfile::tempdir().unwrap();
        let descriptor = root.path().join("assistant-v1.json");
        let live = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = live.local_addr().unwrap();
        let record = json!({"version": 1, "endpoint": format!("http://{address}{ROUTE}")});
        fs::write(&descriptor, record.to_string()).unwrap();
        assert!(Publication::claim(root.path(), "127.0.0.1:23457")
            .unwrap()
            .is_none());
        assert_eq!(published_address(&descriptor).unwrap(), Some(address));
        drop(live);
        let lease = Publication::claim(root.path(), "127.0.0.1:23457")
            .unwrap()
            .unwrap();
        drop(lease);
        assert!(!descriptor.exists());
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
